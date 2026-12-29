// Fast sufficient check for a single winding on wide paths. Use exactly
// the samples of flattenEdge(edge, 0.5), but sort only their x-monotone
// runs. Return 1 for single winding, 0 for complete samples that need a row
// sweep and -1 when only the scalar path can handle this outline.
// Build with fill.c via build.sh, without fast math or FMA contraction.

#include "winding.h"

typedef struct {
  double left, right, low, high;
  Point *p;
  // Direction along the samples, or the source index during the box pass.
  int step;
} Run;

// Match hasSingleWinding, including interpolation from the lower Y
// endpoint and the order of operations on a descending line.
static double ordinate(Point *p, int step, double x) {
  Point *q = p + step;
  if (p->y >= q->y) {
    Point *tmp = q;
    q = p;
    p = tmp;
  }
  double t = (x - p->x) / (q->x - p->x);
  return t <= .5 ? p->y + (q->y - p->y) * t : q->y + (p->y - q->y) * (1 - t);
}

// A pair can change order only if the difference in Y changes sign.
// Between consecutive vertices of either run this difference is linear.
// Advance through just those vertices, not every other run's vertices.
static int compare_runs(Run *a, Run *b, double left, double right) {
  double bound = hi(1, hi(hi(-a->low, a->high), hi(-b->low, b->high)));
  double tolerance = 64 * __DBL_EPSILON__ * bound;
  if (b->low - a->high > tolerance) return -1;
  if (a->low - b->high > tolerance) return 1;
  Point *p = a->p, *q = b->p;
  int s = a->step, t = b->step;
  // Both runs extend strictly past left, so a successor always exists.
  while (p[s].x <= left) p += s;
  while (q[t].x <= left) q += t;
  a->p = p;
  b->p = q;
  double x = left;
  int order = 0;
  for (;;) {
    double u = ordinate(p, s, x), v = ordinate(q, t, x);
    // Allow an exact shared vertex at the boundary of the slice.
    // Fall back for coincident segments and numerically uncertain order.
    if (__builtin_fabs(u - v) <= tolerance) {
      if (u != v || !((x == left && p->x == x && q->x == x) ||
                      (x == right && p[s].x == x && q[t].x == x)))
        return 0;
    }
    int side = (u > v) - (u < v);
    if (side && order && side != order) return 0;
    if (side) order = side;
    if (x == right) return order;
    x = lo(right, lo(p[s].x, q[t].x));
    if (x < right && p[s].x == x) p += s;
    if (x < right && q[t].x == x) q += t;
  }
}

// Insertion sort is cheap on a line of text in visual order. Bound
// work for inputs such as a long path in reverse order.
static int ordered(Run **order, int m) {
  int budget = 32 * m;
  for (int i = 1; i < m; i++) {
    Run *r = order[i];
    int j = i;
    while (j && order[j - 1]->left > r->left) {
      if (--budget <= 0) return 0;
      order[j] = order[j - 1];
      j--;
    }
    order[j] = r;
  }
  return 1;
}

// Subdivisions of the same quadratic can cancel even when their
// tessellations differ. Such curves have overlapping control boxes and
// parallel quadratic coefficients. Defer possible matches to curvesRetrace.
static int may_retrace(Arc *arcs, int n, Run *runs, Run **order) {
  int m = 0;
  double bound = 1;
  for (int i = 0; i < n; i++) {
    Arc *a = arcs + i;
    if (a->count == 1) continue;
    Run *r = runs + m;
    order[m++] = r;
    r->left = lo(a->a.x, lo(a->b.x, a->c.x));
    r->right = hi(a->a.x, hi(a->b.x, a->c.x));
    r->low = lo(a->a.y, lo(a->b.y, a->c.y));
    r->high = hi(a->a.y, hi(a->b.y, a->c.y));
    r->step = i;
    bound = hi(bound, hi(hi(-r->left, r->right), hi(-r->low, r->high)));
  }
  if (!ordered(order, m)) return 1;
  // Each coefficient is at most 4 * bound. Allow ample room for both
  // coordinates of the 64-epsilon reparameterization error and rounding.
  double tol = 4096 * __DBL_EPSILON__ * bound * bound;
  for (int i = 0; i < m; i++) {
    Run *a = order[i];
    const Arc *p = arcs + a->step;
    for (int j = i + 1; j < m && order[j]->left < a->right; j++) {
      if (j - i > 32) return 1;
      Run *b = order[j];
      if (a->high <= b->low || b->high <= a->low) continue;
      const Arc *q = arcs + b->step;
      double ax = (p->b.x - p->c.x) - (p->c.x - p->a.x),
             ay = (p->b.y - p->c.y) - (p->c.y - p->a.y);
      double bx = (q->b.x - q->c.x) - (q->c.x - q->a.x),
             by = (q->b.y - q->c.y) - (q->c.y - q->a.y);
      if (__builtin_fabs(ax * by - bx * ay) > tol) continue;
      // Parallel curvature alone is common on mirrored stems. On the
      // dominant axis of the larger curve, v = control - start satisfies
      // v_small = step * (v_large + first * curvature). Overlapping
      // intervals have |step| <= 1 and -1 < first < 2. Allow an extra
      // curvature unit plus rounding error before ruling out retracing.
      // Leave ties to the full reparameterization in fill-coverage.ts.
      if (hi(__builtin_fabs(ax), __builtin_fabs(ay)) ==
          hi(__builtin_fabs(bx), __builtin_fabs(by)))
        return 1;
      int use_x = hi(__builtin_fabs(ax), __builtin_fabs(bx)) >=
                  hi(__builtin_fabs(ay), __builtin_fabs(by));
      double ap = __builtin_fabs(use_x ? ax : ay), bp = __builtin_fabs(use_x ? bx : by);
      double av = __builtin_fabs(use_x ? p->c.x - p->a.x : p->c.y - p->a.y);
      double bv = __builtin_fabs(use_x ? q->c.x - q->a.x : q->c.y - q->a.y);
      double step = __builtin_sqrt(lo(ap, bp) / hi(ap, bp));
      double delta = ap > bp ? step * av - bv : step * bv - av;
      if (!(__builtin_fabs(delta) > 3 * hi(ap, bp) + 256 * __DBL_EPSILON__ * bound))
        return 1;
    }
  }
  return 0;
}

// Memory layout shared with tryFillCoverageWasm in index.ts. The scratch
// region holds at most two runs per input edge on average. Rounding at
// a stationary point can introduce extra runs, so check the cap as we go.
_Static_assert(sizeof(Arc) == 56 && sizeof(Run) == 40 && sizeof(Run *) == 4 &&
                   sizeof(Point) == 16,
               "wasm32 scratch layout");
__attribute__((export_name("simple_fill"))) int simple_fill(Arc *arcs, int n) {
  int capacity = 2 * n;
  Run *runs = (Run *)(arcs + n);
  Run **order = (Run **)(runs + capacity);
  Point *p = (Point *)(order + capacity);
  if (may_retrace(arcs, n, runs, order)) return -1;
  int m = 0;
  for (int i = 0; i < n; i++) {
    Arc *a = arcs + i;
    *p = a->a;
    int count = (int)a->count;
    Run *r = 0;
    for (int j = 1; j <= count; j++) {
      Point *q = p + 1;
      if (j == count)
        *q = a->b;
      else {
        double t = (double)j / count, u = 1 - t;
        q->x = u * u * a->a.x + 2 * u * t * a->c.x + t * t * a->b.x;
        q->y = u * u * a->a.y + 2 * u * t * a->c.y + t * t * a->b.y;
      }
      if (!__builtin_isfinite(q->x - p->x) || !__builtin_isfinite(q->y - p->y)) return -1;
      int step = (q->x > p->x) - (q->x < p->x);
      if (!step)
        r = 0;
      else {
        if (!r || r->step != step) {
          if (m == capacity) return -1;
          r = runs + m;
          order[m++] = r;
          r->step = step;
          r->low = r->high = p->y;
          if (step > 0) {
            r->p = p;
            r->left = p->x;
          } else {
            r->right = p->x;
          }
        }
        if (step > 0) {
          r->right = q->x;
        } else {
          r->p = q;
          r->left = q->x;
        }
        r->low = lo(r->low, q->y);
        r->high = hi(r->high, q->y);
      }
      p = q;
    }
    p++;
  }
  if (!m) return -1;
  if (!ordered(order, m)) return 0;
  // Sweep the run endpoints. Crossing directions must alternate and
  // the first crossing must have the same direction in every slice.
  Run *active[32];
  int count = 0, next = 0, dir = 0;
  double left = order[0]->left;
  while (next < m || count) {
    int kept = 0;
    for (int j = 0; j < count; j++)
      if (active[j]->right > left) active[kept++] = active[j];
    count = kept;
    while (next < m && order[next]->left == left) {
      if (count == 32) return 0;
      active[count++] = order[next++];
    }
    if (count & 1) return 0;
    double right = next == m ? __builtin_inf() : order[next]->left;
    for (int j = 0; j < count; j++) right = lo(right, active[j]->right);
    for (int j = 1; j < count; j++) {
      Run *r = active[j];
      int k = j;
      while (k) {
        int cmp = compare_runs(active[k - 1], r, left, right);
        if (!cmp) return 0;
        if (cmp < 0) break;
        active[k] = active[k - 1];
        k--;
      }
      active[k] = r;
    }
    for (int j = 0; j < count; j++) {
      if (!dir) dir = active[j]->step;
      if (active[j]->step != ((j & 1) ? -dir : dir)) return 0;
    }
    left = right;
  }
  return 1;
}
