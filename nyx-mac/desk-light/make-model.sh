#!/bin/bash
# Downloads OpenCV's SFace face-matching model (Apache-2.0) and converts it for Core ML. Needs uv. Usage: make-model.sh <NyxDesk binary>
set -euo pipefail
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
curl -fsSL -o "$T/sface.onnx" https://github.com/opencv/opencv_zoo/raw/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx
echo "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79  $T/sface.onnx" | shasum -a 256 -c - >/dev/null
uv run -q --no-project --python 3.12 --with torch==2.7.0 --with coremltools==9.0 --with onnx --with onnx2torch --with setuptools --with 'numpy<2.4' python - "$T" <<'P'
import sys, onnx, torch, coremltools as ct
from onnx2torch import convert
d = sys.argv[1]
net = torch.jit.trace(convert(onnx.load(d + "/sface.onnx")).eval(), torch.rand(1, 3, 112, 112) * 255)
ct.convert(net, inputs=[ct.ImageType(name="face", shape=(1, 3, 112, 112), color_layout=ct.colorlayout.RGB)],
           outputs=[ct.TensorType(name="id")], minimum_deployment_target=ct.target.macOS13).save(d + "/FaceID.mlpackage")
P
"$1" --compile "$T/FaceID.mlpackage"
