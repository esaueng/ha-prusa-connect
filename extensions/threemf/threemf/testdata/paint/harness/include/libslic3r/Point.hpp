// Shim: the Eigen types TriangleSelector uses, as libslic3r names them.
#pragma once
#include <Eigen/Geometry>
#include <cmath>
#include <cstdint>
#include <vector>
namespace Slic3r {
using Vec2i = Eigen::Matrix<int, 2, 1, Eigen::DontAlign>;
using Vec3i = Eigen::Matrix<int, 3, 1, Eigen::DontAlign>;
using Vec3f = Eigen::Matrix<float, 3, 1, Eigen::DontAlign>;
using Vec3d = Eigen::Matrix<double, 3, 1, Eigen::DontAlign>;
using Transform3d = Eigen::Transform<double, 3, Eigen::Affine, Eigen::DontAlign>;
using Transform3f = Eigen::Transform<float, 3, Eigen::Affine, Eigen::DontAlign>;
template<typename T> inline T sqr(T x) { return x * x; }
using std::begin; using std::end;
inline bool is_approx(double a, double b) { return std::abs(a - b) < 1e-6; }
inline bool is_approx(float a, float b) { return std::abs(a - b) < 1e-6f; }
template<typename T> inline T next_idx_modulo(T idx, T modulo) { if (++idx == modulo) idx = 0; return idx; }
template<typename T> inline T prev_idx_modulo(T idx, T modulo) { if (idx == 0) idx = modulo; return --idx; }
inline size_t next_highest_power_of_2(size_t v) { size_t p = 1; while (p < v) p <<= 1; return p; }
static constexpr double EPSILON = 1e-4;
struct BoundingBoxf3 { Vec3d min, max; };
}
