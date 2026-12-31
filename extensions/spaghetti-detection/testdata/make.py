"""Writes the small models the tests of this module run.

None of them holds a trained weight. ops.onnx is a chain of every operation
internal/onnx knows, with random numbers for weights, and ops.json is what ONNX
Runtime answers for it. main.onnx, screen.onnx and verify.onnx stand in for the
real models: they answer how much redder than green a picture is, so a red
picture is a failed print and a grey one is not.

    pip install numpy==2.6.0 onnx==1.24.0 onnxruntime==1.32.0
    python make.py
"""

import json
import pathlib

import numpy as np
import onnx
import onnxruntime
from onnx import TensorProto, helper, numpy_helper

HERE = pathlib.Path(__file__).parent


class Graph:
    def __init__(self, seed=7):
        self.nodes, self.weights, self.count = [], [], 0
        self.random = np.random.default_rng(seed)

    def name(self):
        self.count += 1
        return f"v{self.count}"

    def constant(self, value, kind=np.int64):
        name = self.name()
        tensor = numpy_helper.from_array(np.array(value, dtype=kind))
        self.nodes.append(helper.make_node("Constant", [], [name], value=tensor))
        return name

    def weight(self, *shape, scale=0.3):
        name = self.name()
        value = self.random.normal(0, scale, shape).astype(np.float32)
        self.weights.append(numpy_helper.from_array(value, name))
        return name

    def fixed(self, value):
        name = self.name()
        self.weights.append(numpy_helper.from_array(np.array(value, dtype=np.float32), name))
        return name

    def add(self, op, *inputs, outputs=1, **attributes):
        names = [self.name() for _ in range(outputs)]
        self.nodes.append(helper.make_node(op, list(inputs), names, name=f"{op}_{self.count}", **attributes))
        return names[0] if outputs == 1 else names

    def save(self, path, last, shape_in, shape_out):
        self.nodes.append(helper.make_node("Reshape", [last, self.constant(shape_out)], ["out"]))
        graph = helper.make_graph(
            self.nodes,
            "test",
            [helper.make_tensor_value_info("input", TensorProto.FLOAT, shape_in)],
            [helper.make_tensor_value_info("out", TensorProto.FLOAT, shape_out)],
            self.weights,
        )
        model = helper.make_model(graph, opset_imports=[helper.make_opsetid("", 18)], ir_version=8)
        onnx.checker.check_model(model)
        onnx.save(model, HERE / path)


def every_operation():
    g = Graph()
    x = g.add("Conv", "input", g.weight(16, 3, 3, 3), g.weight(16), kernel_shape=[3, 3], strides=[2, 2],
              pads=[1, 1, 1, 1], group=1, dilations=[1, 1])
    x = g.add("Relu", x)
    for kernel, stride in ((3, 1), (5, 1), (3, 2)):
        pad = kernel // 2
        x = g.add("Conv", x, g.weight(16, 1, kernel, kernel), g.weight(16), kernel_shape=[kernel, kernel],
                  strides=[stride, stride], pads=[pad] * 4, group=16)
    x = g.add("Conv", x, g.weight(24, 16, 1, 1), kernel_shape=[1, 1])
    half = g.add("Mul", x, g.add("Add", g.add("Erf", g.add("Div", x, g.constant(1.4142135, np.float32))),
                                 g.constant(1.0, np.float32)))
    x = g.add("Mul", half, g.constant(0.5, np.float32))

    # The arithmetic a model does on its own shape: [1, 24, 8, 6].
    shape = g.add("Shape", x)
    height = g.add("Gather", shape, g.constant(2), axis=0)
    rest = g.add("Mod", g.add("Sub", g.constant(5), g.add("Mod", height, g.constant(5), fmod=0)), g.constant(5), fmod=0)
    tall = g.add("Cast", g.add("Div", g.add("Mul", g.add("Add", height, rest), g.constant(8)), g.constant(10)), to=7)
    head = g.add("Slice", shape, g.constant([0]), g.constant([2]), g.constant([0]))
    flat = g.add("Concat", head, g.add("Unsqueeze", g.add("Mul", tall, g.constant(6)), g.constant([0])), axis=0)

    x = g.add("Transpose", g.add("Reshape", x, flat), perm=[0, 2, 1])
    x = g.add("LayerNormalization", x, g.weight(24, scale=1.0), g.weight(24), axis=-1, epsilon=1e-5)

    # Attention with two heads.
    q = g.add("Add", g.weight(72), g.add("MatMul", x, g.weight(24, 72)))
    q = g.add("Reshape", q, g.constant([0, -1, 2, 36]))
    q, k, v = g.add("Split", q, g.constant([12, 12, 12]), outputs=3, axis=3)
    q, v = (g.add("Transpose", t, perm=[0, 2, 1, 3]) for t in (q, v))
    k = g.add("Transpose", k, perm=[0, 2, 3, 1])
    scores = g.add("MatMul", g.add("Mul", q, g.constant(0.2887, np.float32)), k)
    places = np.abs(np.arange(48)[:, None] - np.arange(48)[None, :])
    scores = g.add("Add", scores, g.add("Gather", g.weight(2, 48), g.constant(places), axis=1))
    y = g.add("Transpose", g.add("MatMul", g.add("Softmax", scores, axis=-1), v), perm=[0, 2, 1, 3])
    x = g.add("Add", x, g.add("Reshape", y, g.constant([1, 48, 24])))

    one = g.add("Squeeze", g.add("MatMul", x, g.weight(24, 1)), g.constant([2]))
    top = g.add("ReduceLogSumExp", one, g.constant([1]), keepdims=0)
    long = g.add("LpNormalization", g.add("ReduceMean", x, g.constant([1]), keepdims=0), axis=1, p=2)
    out = g.add("Concat", g.add("Reshape", g.add("Sigmoid", top), g.constant([1, 1])), long, axis=1)
    g.save("ops.onnx", out, [1, 3, 32, 24], [1, 25])

    values = np.round(g.random.normal(0, 1, 3 * 32 * 24), 3).astype(np.float32)
    session = onnxruntime.InferenceSession(HERE / "ops.onnx", providers=["CPUExecutionProvider"])
    answer = session.run(None, {"input": values.reshape(1, 3, 32, 24)})[0]
    (HERE / "ops.json").write_text(json.dumps({
        "input": [round(float(v), 3) for v in values], "output": [float(v) for v in answer.reshape(-1)],
    }) + "\n")


def redness(path, side, bias, pair):
    g = Graph()
    red = g.fixed([[[[0.229]], [[-0.224]], [[0.0]]]])
    x = g.add("Conv", "input", red, g.fixed([0.029]), kernel_shape=[1, 1])
    x = g.add("ReduceMean", g.add("Reshape", x, g.constant([1, -1])), g.constant([1]), keepdims=0)
    x = g.add("Mul", g.add("Sub", x, g.constant(bias, np.float32)), g.constant(20.0, np.float32))
    out = g.add("Sigmoid", x)
    if pair:
        out = g.add("Concat", out, x, axis=0)
    g.save(path, out, [1, 3, side, side], [1, 2] if pair else [1])


every_operation()
redness("main.onnx", 224, 0.30, pair=False)
redness("screen.onnx", 256, 0.25, pair=True)
redness("verify.onnx", 224, 0.35, pair=False)
