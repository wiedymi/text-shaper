#pragma once

// Shared wasm32 layout. An arc owns count + 1 consecutive samples, including
// both endpoints. Lines use count = 1 and quadratics use curveSamples(edge, 0.5).
typedef struct {
  double x, y;
} Point;
typedef struct {
  Point a, c, b;
  double count;
} Arc;

static inline double lo(double a, double b) { return a < b ? a : b; }
static inline double hi(double a, double b) { return a > b ? a : b; }
