// Shim: the parts of libslic3r/Geometry.hpp TriangleSelector uses.
#pragma once
#include "libslic3r/Point.hpp"
namespace Slic3r {
template<typename T> inline bool is_in_range(T v, T lo, T hi) { return lo <= v && v <= hi; }
namespace Geometry {
template<typename T> inline T deg2rad(T d) { return T(M_PI) * d / T(180); }
// The scaling factor is the length of each column of the linear part.
struct Transformation {
    Transform3d m;
    explicit Transformation(const Transform3d &t) : m(t) {}
    Vec3d get_scaling_factor() const {
        return Vec3d(m.linear().col(0).norm(), m.linear().col(1).norm(), m.linear().col(2).norm());
    }
};
}
}
