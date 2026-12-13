// Paints small meshes with PrusaSlicer's own TriangleSelector and writes, for
// each scenario, a 3MF model with the painted triangles and a JSON file with
// the strokes and the leaf triangles each state ends with.
#include "TriangleSelector.hpp"

#include <cstdio>
#include <fstream>
#include <functional>
#include <map>
#include <iostream>
#include <sstream>
#include <string>

using namespace Slic3r;

// The painting of one triangle as PrusaSlicer writes it into a 3MF file: its
// bits, four at a time, each group one upper-case hexadecimal digit, the
// first group last.
static std::string triangle_as_string(const TriangleSelector::TriangleSplittingData &data, int triangle_idx) {
    const auto &map = data.triangles_to_split;
    for (size_t i = 0; i < map.size(); ++i) {
        if (map[i].triangle_idx != triangle_idx) continue;
        size_t first = map[i].bitstream_start_idx;
        size_t last  = i + 1 < map.size() ? map[i + 1].bitstream_start_idx : data.bitstream.size();
        std::string digits;
        for (size_t bit = first; bit < last; bit += 4) {
            int value = data.bitstream[bit] | data.bitstream[bit + 1] << 1 | data.bitstream[bit + 2] << 2 |
                        data.bitstream[bit + 3] << 3;
            digits.push_back("0123456789ABCDEF"[value]);
        }
        return std::string(digits.rbegin(), digits.rend());
    }
    return "";
}

struct Op {
    std::string kind;   // patch or fill
    std::string cursor; // sphere or circle
    Vec3f       center;
    Vec3f       camera;
    float       radius = 0;
    float       angle  = 0;
    int         state  = 1;
    float       highlight = 0;
};

struct Layer {
    std::string     name; // supports or seam
    std::vector<Op> ops;
};

struct Scenario {
    std::string          name;
    indexed_triangle_set its;
    std::vector<Layer>   layers;
};

static int facet_at(const indexed_triangle_set &its, const Vec3f &p) {
    int   best      = -1;
    float best_dist = 1e30f;
    for (int f = 0; f < int(its.indices.size()); ++f) {
        Vec3f a = its.vertices[its.indices[f][0]], b = its.vertices[its.indices[f][1]], c = its.vertices[its.indices[f][2]];
        Vec3f n = (b - a).cross(c - a).normalized();
        float d = std::abs(n.dot(p - a));
        // Barycentric test on the plane.
        Vec3f v0 = b - a, v1 = c - a, v2 = p - a;
        float d00 = v0.dot(v0), d01 = v0.dot(v1), d11 = v1.dot(v1), d20 = v2.dot(v0), d21 = v2.dot(v1);
        float den = d00 * d11 - d01 * d01;
        float v = (d11 * d20 - d01 * d21) / den, w = (d00 * d21 - d01 * d20) / den, u = 1 - v - w;
        if (u >= -1e-4f && v >= -1e-4f && w >= -1e-4f && d < best_dist) {
            best      = f;
            best_dist = d;
        }
    }
    return best;
}

static indexed_triangle_set box(float sx, float sy, float sz) {
    indexed_triangle_set its;
    for (int i = 0; i < 8; ++i)
        its.vertices.emplace_back((i & 1) ? sx : 0.f, (i & 2) ? sy : 0.f, (i & 4) ? sz : 0.f);
    // Outward, counter-clockwise.
    int faces[12][3] = {{0, 2, 1}, {1, 2, 3}, {4, 5, 6}, {5, 7, 6}, {0, 1, 4}, {1, 5, 4},
                        {2, 6, 3}, {3, 6, 7}, {0, 4, 2}, {2, 4, 6}, {1, 3, 5}, {3, 7, 5}};
    for (auto &f : faces) its.indices.emplace_back(f[0], f[1], f[2]);
    return its;
}

// An icosahedron split twice and pushed onto a sphere.
static indexed_triangle_set ball(float r, Vec3f c) {
    indexed_triangle_set its;
    const float t = (1.f + std::sqrt(5.f)) / 2.f;
    std::vector<Vec3f> v = {{-1, t, 0}, {1, t, 0}, {-1, -t, 0}, {1, -t, 0}, {0, -1, t}, {0, 1, t},
                            {0, -1, -t}, {0, 1, -t}, {t, 0, -1}, {t, 0, 1}, {-t, 0, -1}, {-t, 0, 1}};
    std::vector<Vec3i> f = {{0, 11, 5}, {0, 5, 1}, {0, 1, 7}, {0, 7, 10}, {0, 10, 11}, {1, 5, 9}, {5, 11, 4},
                            {11, 10, 2}, {10, 7, 6}, {7, 1, 8}, {3, 9, 4}, {3, 4, 2}, {3, 2, 6}, {3, 6, 8},
                            {3, 8, 9}, {4, 9, 5}, {2, 4, 11}, {6, 2, 10}, {8, 6, 7}, {9, 8, 1}};
    for (auto &p : v) p.normalize();
    for (int level = 0; level < 2; ++level) {
        std::map<std::pair<int, int>, int> mid;
        auto midpoint = [&](int a, int b) {
            auto key = std::minmax(a, b);
            auto it  = mid.find(key);
            if (it != mid.end()) return it->second;
            v.push_back((v[a] + v[b]).normalized());
            return mid[key] = int(v.size()) - 1;
        };
        std::vector<Vec3i> next;
        for (auto &t3 : f) {
            int a = midpoint(t3[0], t3[1]), b = midpoint(t3[1], t3[2]), cc = midpoint(t3[2], t3[0]);
            next.emplace_back(t3[0], a, cc);
            next.emplace_back(t3[1], b, a);
            next.emplace_back(t3[2], cc, b);
            next.emplace_back(a, b, cc);
        }
        f = next;
    }
    for (auto &p : v) its.vertices.push_back(p * r + c);
    its.indices = f;
    return its;
}

static void apply(TriangleSelector &sel, const indexed_triangle_set &its, const Op &op) {
    const Transform3d identity = Transform3d::Identity();
    int facet = facet_at(its, op.center);
    if (facet < 0) {
        std::cerr << "no facet under the cursor\n";
        std::exit(1);
    }
    auto state = TriangleStateType(op.state);
    if (op.kind == "patch") {
        auto type = op.cursor == "sphere" ? TriangleSelector::CursorType::SPHERE : TriangleSelector::CursorType::CIRCLE;
        auto cursor = TriangleSelector::SinglePointCursor::cursor_factory(op.center, op.camera, op.radius, type, identity,
                                                                         TriangleSelector::ClippingPlane());
        sel.select_patch(facet, std::move(cursor), state, identity, true, op.highlight);
    } else {
        sel.seed_fill_select_triangles(op.center, facet, identity, TriangleSelector::ClippingPlane(), op.angle, 0.02f,
                                       op.highlight, TriangleSelector::ForceReselection::YES);
        sel.seed_fill_apply_on_triangles(state);
    }
}

static std::string num(float v) {
    char buf[64];
    std::snprintf(buf, sizeof buf, "%.9g", double(v));
    return buf;
}

static std::string vec(const Vec3f &v) { return "[" + num(v.x()) + "," + num(v.y()) + "," + num(v.z()) + "]"; }

int main(int argc, char **argv) {
    std::string out_dir = argc > 1 ? argv[1] : ".";
    std::vector<Scenario> scenarios;

    {
        Scenario s{"box", box(40, 20, 10), {}};
        Layer supports{"supports", {}};
        supports.ops.push_back({"patch", "circle", {10, 10, 0}, {10, 10, -100}, 3, 0, 1, 0});
        supports.ops.push_back({"patch", "sphere", {30, 6, 0}, {30, 6, -100}, 2.5f, 0, 2, 0});
        supports.ops.push_back({"patch", "circle", {11.5f, 10, 0}, {11.5f, 10, -100}, 1.2f, 0, 0, 0});
        supports.ops.push_back({"fill", "", {40, 10, 5}, {100, 10, 5}, 0, 30, 1, 0});
        s.layers.push_back(supports);
        Layer seam{"seam", {}};
        seam.ops.push_back({"patch", "sphere", {0, 10, 5}, {-100, 10, 5}, 2, 0, 1, 0});
        seam.ops.push_back({"patch", "circle", {20, 0, 5}, {20, -100, 5}, 1.6f, 0, 2, 0});
        s.layers.push_back(seam);
        scenarios.push_back(s);
    }
    {
        Scenario s{"ball", ball(10, {0, 0, 10}), {}};
        Layer supports{"supports", {}};
        supports.ops.push_back({"patch", "circle", {0.3f, -0.2f, 0.05f}, {0.3f, -0.2f, -100}, 4, 0, 1, 0});
        supports.ops.push_back({"patch", "sphere", {7.07f, 0, 2.93f}, {50, 0, -40}, 3, 0, 1, 50});
        supports.ops.push_back({"fill", "", {0, 0, 20}, {0, 0, 100}, 0, 10, 2, 0});
        s.layers.push_back(supports);
        Layer seam{"seam", {}};
        seam.ops.push_back({"patch", "circle", {0, -10, 10}, {0, -100, 10}, 2.5f, 0, 1, 0});
        s.layers.push_back(seam);
        scenarios.push_back(s);
    }

    for (Scenario &s : scenarios) {
        TriangleMesh mesh{s.its};
        std::ostringstream model, json;
        std::vector<TriangleSelector::TriangleSplittingData> data;
        json << "{\n \"name\": \"" << s.name << "\",\n \"layers\": [\n";
        for (size_t l = 0; l < s.layers.size(); ++l) {
            TriangleSelector sel(mesh);
            for (const Op &op : s.layers[l].ops) apply(sel, s.its, op);
            data.push_back(sel.serialize());
            json << "  {\"name\": \"" << s.layers[l].name << "\", \"ops\": [";
            for (size_t i = 0; i < s.layers[l].ops.size(); ++i) {
                const Op &op = s.layers[l].ops[i];
                json << (i ? ",\n   " : "\n   ") << "{\"kind\": \"" << op.kind << "\", \"cursor\": \"" << op.cursor
                     << "\", \"center\": " << vec(op.center) << ", \"camera\": " << vec(op.camera)
                     << ", \"radius\": " << num(op.radius) << ", \"angle\": " << num(op.angle)
                     << ", \"state\": " << op.state << ", \"highlight\": " << num(op.highlight)
                     << ", \"facet\": " << facet_at(s.its, op.center) << "}";
            }
            json << "],\n   \"leaves\": {";
            for (int state = 1; state <= 2; ++state) {
                indexed_triangle_set leaves = sel.get_facets(TriangleStateType(state));
                json << (state > 1 ? ", " : "") << "\"" << state << "\": [";
                for (size_t t = 0; t < leaves.indices.size(); ++t) {
                    json << (t ? "," : "") << "[" << vec(leaves.vertices[leaves.indices[t][0]]) << ","
                         << vec(leaves.vertices[leaves.indices[t][1]]) << "," << vec(leaves.vertices[leaves.indices[t][2]])
                         << "]";
                }
                json << "]";
            }
            json << "}}" << (l + 1 < s.layers.size() ? "," : "") << "\n";
        }
        json << " ]\n}\n";

        model << "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<model unit=\"millimeter\" xml:lang=\"en-US\" "
                 "xmlns=\"http://schemas.microsoft.com/3dmanufacturing/core/2015/02\" "
                 "xmlns:slic3rpe=\"http://schemas.slic3r.org/3mf/2017/06\">\n"
                 " <metadata name=\"slic3rpe:Version3mf\">1</metadata>\n <resources>\n"
                 "  <object id=\"1\" type=\"model\">\n   <mesh>\n    <vertices>\n";
        for (const auto &v : s.its.vertices)
            model << "     <vertex x=\"" << num(v.x()) << "\" y=\"" << num(v.y()) << "\" z=\"" << num(v.z()) << "\"/>\n";
        model << "    </vertices>\n    <triangles>\n";
        for (int t = 0; t < int(s.its.indices.size()); ++t) {
            model << "     <triangle v1=\"" << s.its.indices[t][0] << "\" v2=\"" << s.its.indices[t][1] << "\" v3=\""
                  << s.its.indices[t][2] << "\"";
            const char *attrs[] = {"slic3rpe:custom_supports", "slic3rpe:custom_seam"};
            for (size_t l = 0; l < s.layers.size(); ++l) {
                std::string text = triangle_as_string(data[l], t);
                if (!text.empty()) model << " " << attrs[s.layers[l].name == "seam" ? 1 : 0] << "=\"" << text << "\"";
            }
            model << "/>\n";
        }
        model << "    </triangles>\n   </mesh>\n  </object>\n </resources>\n <build>\n"
                 "  <item objectid=\"1\" transform=\"1 0 0 0 1 0 0 0 1 100 100 0\" printable=\"1\"/>\n </build>\n</model>\n";

        std::ofstream(out_dir + "/" + s.name + ".model") << model.str();
        std::ofstream(out_dir + "/" + s.name + ".json") << json.str();
        std::cout << s.name << ": " << s.its.indices.size() << " triangles\n";
    }
    return 0;
}
