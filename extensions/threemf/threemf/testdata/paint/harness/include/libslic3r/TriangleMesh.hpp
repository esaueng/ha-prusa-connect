// Shim: the mesh types TriangleSelector uses.
#pragma once
#include "libslic3r/Point.hpp"
#include <map>
namespace Slic3r {
using stl_vertex = Vec3f;
using stl_triangle_vertex_indices = Vec3i;
struct indexed_triangle_set {
    std::vector<stl_vertex> vertices;
    std::vector<stl_triangle_vertex_indices> indices;
};
struct indexed_triangle_set_with_color {
    std::vector<stl_triangle_vertex_indices> indices;
    std::vector<stl_vertex> vertices;
    std::vector<uint8_t> colors;
};
enum class AdditionalMeshInfo { None, Color };
template<AdditionalMeshInfo I> struct IndexedTriangleSetType;
template<> struct IndexedTriangleSetType<AdditionalMeshInfo::None> { using type = indexed_triangle_set; };
template<> struct IndexedTriangleSetType<AdditionalMeshInfo::Color> { using type = indexed_triangle_set_with_color; };
struct TriangleMesh { indexed_triangle_set its; };
// Neighbour j of a face shares its edge from corner j to corner j + 1.
inline std::vector<Vec3i> its_face_neighbors(const indexed_triangle_set &its) {
    std::map<std::pair<int, int>, int> edge;
    for (int f = 0; f < int(its.indices.size()); ++f)
        for (int j = 0; j < 3; ++j) edge[{its.indices[f][j], its.indices[f][(j + 1) % 3]}] = f;
    std::vector<Vec3i> out(its.indices.size(), Vec3i(-1, -1, -1));
    for (int f = 0; f < int(its.indices.size()); ++f)
        for (int j = 0; j < 3; ++j) {
            auto it = edge.find({its.indices[f][(j + 1) % 3], its.indices[f][j]});
            out[f][j] = it == edge.end() ? -1 : it->second;
        }
    return out;
}
inline std::vector<Vec3f> its_face_normals(const indexed_triangle_set &its) {
    std::vector<Vec3f> out;
    for (const auto &t : its.indices) {
        Vec3f a = its.vertices[t[0]], b = its.vertices[t[1]], c = its.vertices[t[2]];
        out.push_back((b - a).cross(c - a).normalized());
    }
    return out;
}
}
