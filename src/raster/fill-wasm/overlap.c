// Correct overlapping line and quadratic paths without revisiting every
// stroke at each vertex of unrelated glyphs. See correctFillCoverage in
// ../fill-coverage.ts. No fast math, including fused multiply-add.
//
// Split a row at empty columns. No segment passes through these cuts, so
// the winding at each cut is constant over the height of the row. Within
// a group we can integrate at its own vertices and crossings. Subdivision
// preserves trapezoid area but can change the last bits of a sum. Replay
// sensitive sums at *all* row events in the scalar order before flooring.
//
// Any unsupported geometry or exhausted work buffer returns -1 to the
// caller. The caller commits no corrections until the entire path succeeds.

#include "winding.h"

// One row of a sampled segment. p is the lower-Y endpoint and p[dir] the
// other endpoint. Horizontal segments (dir = 0) only connect groups.
typedef struct {
  Point *p;
  double lo, hi;
  int next;
  int dir;
} Segment;
typedef struct {
  double top, bottom, x;
  Segment *edge;
} Boundary;
// A group may only supply crossing events for another group's replay.
typedef enum { Local, ReplayGroup, ReplayPixel, CrossingsOnly } Pass;
typedef struct {
  int left, right, limit, wind;
  int next, count, active;
  Pass pass;
  int x, unstable;
  double start, end, expire;
} Group;

#define MAX_ROW 8192
#define MAX_ACTIVE 1024
#define MAX_GROUPS 128
#define MAX_TICKS (MAX_ROW + 2)
#define BINS 256

typedef struct {
  double cuts[MAX_TICKS];
  int link[MAX_TICKS], bucket[BINS];
  double ticks[MAX_TICKS];
  Segment *order[MAX_ROW];
  Boundary active[MAX_ACTIVE];
  Group groups[MAX_GROUPS];
  int rows[256];
  double area[4096];
  unsigned char signs[4096];
} Scratch;
_Static_assert(sizeof(Scratch) <= 300000 && sizeof(Segment) == 32,
               "wasm32 overlap scratch layout");

// These margins only increase work, never snap a coordinate or a coverage.
// With coordinates bounded by 8192, a 1e-9 gap is over 500 ulps. Keep
// near-boundary segments together and reject uncertain crossing order.
#define ORDER_GAP 1e-9
#define JOIN_GAP 1e-8
#define ROUNDING_MARGIN 1e-5

static inline double lerp(double a, double b, double t) {
  return t <= .5 ? a + (b - a) * t : b + (a - b) * (1 - t);
}
static inline double at(Segment *e, double y) {
  Point *a = e->p, *b = a + e->dir;
  return lerp(a->x, b->x, (y - a->y) / (b->y - a->y));
}
static inline double tolerance(Boundary *a, Boundary *b) {
  return (__builtin_fabs(a->top) + __builtin_fabs(b->top) + __builtin_fabs(a->bottom) +
          __builtin_fabs(b->bottom)) *
         (4 * __DBL_EPSILON__);
}
static inline double pixel(double a, double b, int x) {
  double l = lo(a, b) - x, h = hi(a, b) - x;
  if (h <= 0) return 0;
  if (l >= 1) return 1;
  if (l >= 0 && h <= 1) return (l + h) * 0.5;
  double start = hi(0, l), end = lo(1, h);
  return ((end - start) * (end + start) * .5 + hi(0, h - 1)) / (h - l);
}
// Keep distinct vertex heights in sorted buckets for the full-row replay.
// Slot zero is the end marker. Reject a row with more than MAX_ROW distinct cuts.
static inline int cut(Scratch *s, int n, double y, int row) {
  if (y <= row || y >= row + 1) return n;
  int bin = (int)((y - row) * BINS);
  int *slot = s->bucket + bin;
  while (*slot && s->cuts[*slot] < y) slot = s->link + *slot;
  if (*slot && s->cuts[*slot] == y) return n;
  if (n > MAX_ROW) return -1;
  s->cuts[n] = y;
  s->link[n] = *slot;
  *slot = n;
  return n + 1;
}

static void activate(Scratch *s, Group *group, double top, double bottom) {
  Boundary *act = s->active + group->active;
  int count = 0;
  for (int i = 0; i < group->count; i++) {
    Segment *e = act[i].edge;
    if (e->p[e->dir].y > top) act[count++].edge = e;
  }
  while (group->next < group->limit) {
    Segment *e = s->order[group->next];
    if (e->p->y > top) break;
    group->next++;
    if (e->dir && e->p[e->dir].y > top) act[count++].edge = e;
  }
  group->count = count;
  // The local pass ruled out ties and crossings for this pixel. Its
  // order holds until the first edge starts or ends, even if other
  // groups contribute hundreds of intervening vertex heights.
  if (group->pass == ReplayPixel) {
    double expire = group->next < group->limit ? s->order[group->next]->p->y : top + 1;
    for (int i = 0; i < count; i++) {
      Segment *e = act[i].edge;
      expire = lo(expire, e->p[e->dir].y);
      double x = at(e, top), z = at(e, bottom);
      int j = i;
      while (j && (act[j - 1].top > x || (act[j - 1].top == x && act[j - 1].x > z))) {
        act[j] = act[j - 1];
        j--;
      }
      act[j] = (Boundary){x, 0, z, e};
    }
    group->expire = expire;
    return;
  }
  for (int i = 0; i < count; i++) {
    Boundary *b = act + i;
    b->top = b->x = at(b->edge, top);
    b->bottom = at(b->edge, bottom);
  }
}

// Near a vertex or crossing, a short interval may be too narrow for
// crossingTolerance. Bound how far the tip can travel in X before its
// edges separate by ORDER_GAP. If it can reach another column, only the
// original row splits can decide which pixels receive a winding sign.
static int ambiguous_tip(Boundary *a, Boundary *b, double x) {
  double motion =
      hi(__builtin_fabs(a->bottom - a->top), __builtin_fabs(b->bottom - b->top));
  double opening = __builtin_fabs((a->top - b->top) - (a->bottom - b->bottom));
  double distance = __builtin_fabs(x - __builtin_nearbyint(x));
  return opening <= ORDER_GAP || (distance - JOIN_GAP) * opening <= motion * ORDER_GAP;
}

// Use the same stable order and crossing parameter as crossingOrder and
// the scalar row sweep. Negative means the order is numerically ambiguous.
static double next_crossing(Group *group, Boundary *act, double t, int steps, double top,
                            double bottom) {
  double end = 1;
  for (int i = 1; i < group->count; i++) {
    Boundary b = act[i];
    int j = i;
    while (j) {
      Boundary *a = act + j - 1;
      double dx = a->x - b.x;
      if (t == 0 && dx != 0 && __builtin_fabs(dx) < ORDER_GAP) return -1;
      if ((__builtin_fabs(dx) > tolerance(a, &b) ? dx : a->bottom - b.bottom) <= 0) break;
      act[j] = *a;
      j--;
    }
    act[j] = b;
  }
  for (int i = 1; i < group->count; i++) {
    Boundary *a = act + i - 1, *b = act + i;
    if (group->pass == Local && t == 0 && (a->bottom == b->bottom || a->x == b->x)) {
      group->unstable = 1;
      if (ambiguous_tip(a, b, a->x == b->x ? a->x : a->bottom)) group->pass = ReplayGroup;
    }
    if (a->bottom != b->bottom && __builtin_fabs(a->bottom - b->bottom) < ORDER_GAP)
      return -1;
    if (a->bottom <= b->bottom) continue;
    double gap = b->x - a->x;
    if (gap <= tolerance(a, b)) continue;
    double event = t + (1 - t) * (gap / (gap + a->bottom - b->bottom));
    if (event > t && event < 1) {
      double x = lerp(a->top, a->bottom, event);
      if (group->pass == Local) {
        // A different subdivision can put a crossing on the other
        // side of an integer column. Recheck shallow and repeated
        // crossings with the original row events as well.
        if (steps > 1 || ambiguous_tip(a, b, x)) group->pass = ReplayGroup;
        if (!group->end) group->start = top;
        group->end = bottom;
      }
      end = lo(end, event);
    }
  }
  return end;
}

// A single rounding-sensitive pixel in a group with strictly ordered
// edges. Only its sum needs replay, keeping the original interval order.
static void replay_pixel(Scratch *s, Group *group, Boundary *act, int rule, double top,
                         double bottom, double t, double end, double dy) {
  if (group->expire < bottom) activate(s, group, top, bottom);
  int winding = group->wind;
  int x = group->x;
  double l = 0;
  double area = s->area[x];
  for (int i = 0; i < group->count; i++) {
    Segment *e = act[i].edge;
    if (e->lo > x + 1 + ORDER_GAP) break;
    if (e->hi < x - ORDER_GAP) {
      winding += e->dir;
      continue;
    }
    double r;
    if (e->p->x == e->p[e->dir].x) {
      r = lo(1, hi(0, e->p->x - x));
    } else {
      double a = at(e, top), b = at(e, bottom);
      r = pixel(t == 0 ? a : lerp(a, b, t), end == 1 ? b : lerp(a, b, end), x);
    }
    if (winding && (!rule || (winding & 1))) area += (r - l) * dy;
    winding += e->dir;
    l = r;
  }
  if (winding && (!rule || (winding & 1))) area += (1 - l) * dy;
  s->area[x] = area;
}

// The sentinel edges are outside the group's pixel range. They represent
// the incoming and outgoing winding of intervals that span a cut.
static void accumulate(Scratch *s, Group *group, Boundary *act, int rule, double end,
                       double dy) {
  int winding = group->wind;
  double l0 = group->left - 1, l1 = l0;
  for (int i = 0; i <= group->count; i++) {
    double r0 = group->right + 1, r1 = r0;
    if (i < group->count) {
      Boundary *b = act + i;
      r0 = b->x;
      r1 = end == 1 ? b->bottom : lerp(b->top, b->bottom, end);
      b->x = r1;
    }
    if (winding) {
      int first = hi(group->left, __builtin_floor(lo(l0, l1)));
      int last = lo(group->right, __builtin_ceil(hi(r0, r1)));
      double tol = (i > 0 && i < group->count) ? tolerance(act + i - 1, act + i) : 0;
      if (hi(r0 - l0, r1 - l1) > tol) {
        int sign = winding > 1 || winding < -1 ? 3 : winding > 0 ? 1 : 2;
        for (int x = first; x < last; x++) {
          s->signs[x] |= sign;
          if (!rule || (winding & 1))
            s->area[x] += (pixel(r0, r1, x) - pixel(l0, l1, x)) * dy;
        }
      }
    }
    if (i < group->count) winding += act[i].edge->dir;
    l0 = r0;
    l1 = r1;
  }
}

static inline int relevant(Group *group, double top) {
  return group->pass != CrossingsOnly || (top >= group->start && top < group->end);
}

static int sweep(Scratch *s, Group *groups, int n, int m, int rule) {
  // Keep strictly ordered pixel sums out of the crossing search.
  int search = m;
  for (int g = 0; g < search;) {
    if (groups[g].pass != ReplayPixel) {
      g++;
      continue;
    }
    Group temp = groups[g];
    groups[g] = groups[--search];
    groups[search] = temp;
  }
  for (int v = 1; v < n; v++) {
    double top = s->ticks[v - 1], bottom = s->ticks[v];
    int steps = 0;
    for (double t = 0; t < 1;) {
      if (++steps > 32) return 0;
      double end = 1;
      for (int g = 0; g < search; g++) {
        Group *group = groups + g;
        if (!relevant(group, top)) continue;
        if (t == 0) activate(s, group, top, bottom);
        double event =
            next_crossing(group, s->active + group->active, t, steps, top, bottom);
        if (event < 0) return 0;
        end = lo(end, event);
      }
      double dy = (bottom - top) * (end - t);
      for (int g = 0; g < search; g++) {
        Group *group = groups + g;
        if (!relevant(group, top)) continue;
        Boundary *act = s->active + group->active;
        if (group->pass == CrossingsOnly) {
          if (end != 1)
            for (int i = 0; i < group->count; i++)
              act[i].x = lerp(act[i].top, act[i].bottom, end);
        } else {
          accumulate(s, group, act, rule, end, dy);
        }
      }
      for (int g = search; g < m; g++) {
        Group *group = groups + g;
        replay_pixel(s, group, s->active + group->active, rule, top, bottom, t, end, dy);
      }
      t = end;
    }
  }
  return 1;
}

static int before(Segment *a, Segment *b) {
  Point *p = a->p, *q = b->p;
  if (p->y != q->y) return p->y < q->y;
  if (p[a->dir].y != q[b->dir].y) return p[a->dir].y < q[b->dir].y;
  if (p->x != q->x) return p->x < q->x;
  return p[a->dir].x < q[b->dir].x;
}
static int row_scan(Scratch *s, Segment *edges, int row, int width, int rule) {
  // Most glyph runs arrive in visual order. Limit insertion sort work on
  // adversarial or reversed paths.
  int count = 0, budget = MAX_ROW * 64;
  for (int index = s->rows[row]; index >= 0; index = edges[index].next) {
    Segment *e = edges + index;
    if (count >= MAX_ROW) return 0;
    int j = count++;
    while (j && s->order[j - 1]->lo > e->lo) {
      if (--budget == 0) return 0;
      s->order[j] = s->order[j - 1];
      j--;
    }
    s->order[j] = e;
  }
  int wind = 0, m = 0, slots = 0, prev = 0, replay = 0;
  // Group all segments that can touch the same pixel, even outside
  // the clip. A crossing there still splits the row inside the clip.
  for (int i = 0; i < count;) {
    int start = i;
    int left = hi(0, __builtin_floor(s->order[i]->lo));
    double right = __builtin_floor(s->order[i]->hi + JOIN_GAP) + 1;
    int delta = 0, complex = 0, vertical = 0;
    double low[2] = {1e30, 1e30}, high[2] = {-1e30, -1e30};
    double minX[2] = {1e30, 1e30}, maxX[2] = {-1e30, -1e30};
    do {
      Segment *e = s->order[i++];
      right = hi(right, __builtin_floor(e->hi + JOIN_GAP) + 1);
      if (!e->dir) continue;
      if (e->p->y <= row) delta += e->dir;
      if (e->lo == e->hi) vertical |= e->dir > 0 ? 1 : 2;
      int k = e->dir > 0;
      double y0 = e->p->y, y1 = e->p[e->dir].y;
      if (y0 < high[k] && y1 > low[k]) complex = 1;
      low[k] = lo(low[k], y0);
      high[k] = hi(high[k], y1);
      minX[k] = lo(minX[k], e->lo);
      maxX[k] = hi(maxX[k], e->hi);
    } while (i < count && s->order[i]->lo < right);
    int after = wind + delta;
    // With one direction only, the incoming and outgoing winding
    // bound every interval. Otherwise check the signs' possible order
    // and whether two edges of the same sign can be active together.
    int both = high[0] > -1e30 && high[1] > -1e30;
    if (!both) complex = 0;
    int last = lo(width, right);
    if (wind > 1 || wind < -1) {
      for (int x = prev; x < left && x < width; x++) {
        s->signs[x] = 3;
        s->area[x] = (!rule || (wind & 1)) ? 1 : 0;
      }
    }
    if (wind > 1 || wind < -1 || after > 1 || after < -1 || delta > 1 || delta < -1)
      complex = 1;
    if (both) {
      // Opposite verticals can coincide even in otherwise disjoint
      // ranges. Canceled edges must not add an end tick to another sum.
      if (vertical == 3 && (maxX[0] == minX[1] || maxX[1] == minX[0])) complex = 1;
      if (wind == 0)
        complex |= maxX[0] > minX[1] && maxX[1] > minX[0];
      else if (wind < 0)
        complex |= maxX[1] > minX[0];
      else
        complex |= maxX[0] > minX[1];
    }
    if (complex) {
      if (m == MAX_GROUPS || slots + i - start > MAX_ACTIVE || i - start > 128) return 0;
      for (int j = start + 1; j < i; j++) {
        Segment *e = s->order[j];
        int k = j;
        while (k > start && before(e, s->order[k - 1])) {
          s->order[k] = s->order[k - 1];
          k--;
        }
        // Let the scalar sweep compact coincident segments.
        if (k > start && e->dir && !before(s->order[k - 1], e)) return 0;
        s->order[k] = e;
      }
      Group *q = s->groups + m;
      *q = (Group){.left = left,
                   .right = last,
                   .limit = i,
                   .wind = wind,
                   .next = start,
                   .active = slots};
      // Collect the usually short local list of distinct vertex heights.
      int ticks = 1;
      s->ticks[0] = row;
      for (int j = start; j < i; j++) {
        Segment *e = s->order[j];
        if (!e->dir) continue;
        double yy[2] = {e->p->y, e->p[e->dir].y};
        for (int a = 0; a < 2; a++) {
          double t = yy[a];
          if (t <= row || t >= row + 1) continue;
          int k = ticks;
          while (s->ticks[k - 1] > t) k--;
          if (s->ticks[k - 1] < t) {
            for (int j = ticks; j > k; j--) s->ticks[j] = s->ticks[j - 1];
            s->ticks[k] = t;
            ticks++;
          }
        }
      }
      s->ticks[ticks++] = row + 1;

      if (!sweep(s, q, ticks, 1, rule)) return 0;
      // Only integer thresholds 1..255 can change the clamped byte.
      // The margin is measured in gray levels.
      for (int k = left; k < last; k++)
        if (s->signs[k] == 3) {
          double c = s->area[k] * 256;
          double threshold = __builtin_nearbyint(c);
          if (threshold >= 1 && threshold <= 255 &&
              __builtin_fabs(c - threshold) < ROUNDING_MARGIN) {
            if (q->pass != Local || q->end || q->unstable)
              q->pass = ReplayGroup;
            else {
              q->pass = ReplayPixel;
              q->x = k;
            }
          }
        }
      // Retain only the groups that can affect a full-row replay.
      if (q->pass != Local)
        replay = 1;
      else if (q->end)
        q->pass = CrossingsOnly;
      if (q->pass != Local) {
        m++;
        slots += i - start;
        q->next = start;
        q->count = 0;
      }
    }
    prev = hi(0, last);
    wind = after;
  }
  if (wind) return 0;
  if (!replay) return 1;
  // Subdivide using every non-horizontal edge vertex, even those of
  // distant glyphs. CrossingsOnly groups supply the remaining splits.
  for (int g = 0; g < m; g++) {
    Group *a = s->groups + g;
    if (a->pass == ReplayPixel)
      s->area[a->x] = 0;
    else if (a->pass == ReplayGroup)
      for (int x = a->left; x < a->right; x++) {
        s->area[x] = 0;
        s->signs[x] = 0;
      }
  }
  int n = 1;
  for (int i = 0; i < BINS; i++) s->bucket[i] = 0;
  for (int j = 0; j < count; j++) {
    Segment *e = s->order[j];
    if (e->dir) {
      n = cut(s, n, e->p->y, row);
      if (n < 0) return 0;
      n = cut(s, n, e->p[e->dir].y, row);
      if (n < 0) return 0;
    }
  }
  n = 0;
  s->ticks[n++] = row;
  for (int i = 0; i < BINS; i++)
    for (int j = s->bucket[i]; j; j = s->link[j]) s->ticks[n++] = s->cuts[j];
  s->ticks[n++] = row + 1;
  return sweep(s, s->groups, n, m, rule);
}

__attribute__((export_name("overlap_fill"))) int
overlap_fill(Arc *arcs, int n, Scratch *s, int width, int height, int rule, int limit) {
  // Scratch starts immediately after the samples left by simple_fill.
  // Prepend in reverse path order to preserve visual order within rows.
  Segment *edges = (Segment *)(s + 1);
  int cap = (limit - (int)edges) / (int)sizeof(Segment);
  int size = 0;
  for (int y = 0; y < height; y++) s->rows[y] = -1;
  Point *p = (Point *)s;
  for (int i = n - 1; i >= 0; i--) {
    int k = (int)arcs[i].count;
    p--;
    for (int j = 0; j < k; j++) {
      Point *q = p--;
      if (__builtin_fabs(p->x) > 8192 || __builtin_fabs(p->y) > 8192 ||
          __builtin_fabs(q->x) > 8192 || __builtin_fabs(q->y) > 8192)
        return -1;
      if ((q->x != p->x && __builtin_fabs(q->x - p->x) < 1e-10) ||
          (q->y != p->y && __builtin_fabs(q->y - p->y) < 1e-10))
        return -1;
      int dir = (q->y > p->y) - (q->y < p->y);
      Point *a = dir < 0 ? q : p, *b = dir < 0 ? p : q;
      int y0 = hi(0, __builtin_floor(a->y)), y1 = lo(height, __builtin_ceil(b->y));
      for (int y = y0; y < y1; y++) {
        if (size >= cap) return -1;
        Segment *e = edges + size;
        e->p = a;
        e->dir = dir;
        double x0 = a->y < y ? at(e, y) : a->x, x1 = b->y > y + 1 ? at(e, y + 1) : b->x;
        e->lo = lo(x0, x1);
        e->hi = hi(x0, x1);
        e->next = s->rows[y];
        s->rows[y] = size++;
      }
    }
  }
  // The arc and run storage can now hold packed (pixel index, gray)
  // pairs. Stop before the first sample, which later rows still read.
  int *out = (int *)arcs, len = 0;
  int capacity = ((int)p - (int)arcs) / (int)sizeof(int);
  for (int y = 0; y < height; y++) {
    if (s->rows[y] < 0) continue;
    for (int x = 0; x < width; x++) {
      s->area[x] = 0;
      s->signs[x] = 0;
    }
    if (!row_scan(s, edges, y, width, rule)) return -1;
    for (int x = 0; x < width; x++) {
      if (s->signs[x] != 3) continue;
      if (len >= 8192 || len >= capacity) return -1;
      int coverage = lo(255, hi(0, __builtin_floor(s->area[x] * 256)));
      out[len++] = ((y * width + x) << 8) | coverage;
    }
  }
  return len;
}
