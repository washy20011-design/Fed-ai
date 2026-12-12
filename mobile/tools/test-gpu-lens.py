"""Optional CPU Skia check: pip install skia-python numpy.
This compiles the exact shader from Java and checks its pixel output.
It is NOT an Android RuntimeShader/GPU/device or WebView capture test.
"""
from pathlib import Path
import json
import re
import numpy as np
import skia

root = Path(__file__).resolve().parents[1]
java = (root / 'android/app/src/main/java/ai/fed/mobile/FedGlassPlugin.java').read_text()
block = java.split('private static final String AGSL =', 1)[1].split('\n\n        LensView', 1)[0]
shader_text = ''.join(json.loads(value) for value in re.findall(r'"(?:[^"\\]|\\.)*"', block))
effect = skia.RuntimeEffect.MakeForShader(shader_text)
assert effect is not None
source = np.zeros((132, 232, 4), dtype=np.uint8)
for y in range(132):
    for x in range(232):
        source[y, x] = [240 if (x // 7 + y // 7) % 2 else 20, y % 256, x % 256, 255]
image = skia.Image.fromarray(source, colorType=skia.ColorType.kRGBA_8888_ColorType)

def render(strength):
    builder = skia.RuntimeShaderBuilder(effect)
    builder.setChild('source', image.makeShader(skia.TileMode.kClamp, skia.TileMode.kClamp))
    builder.setUniform('size', skia.V2(200, 100))
    builder.setUniform('origin', skia.V2(16, 16))
    builder.setUniform('radius', 28.0)
    builder.setUniform('bevel', 10.0)
    builder.setUniform('strength', float(strength))
    surface = skia.Surface(200, 100)
    surface.getCanvas().clear(skia.ColorTRANSPARENT)
    surface.getCanvas().drawRect(skia.Rect.MakeWH(200, 100), skia.Paint(Shader=builder.makeShader()))
    return surface.makeImageSnapshot().toarray(colorType=skia.ColorType.kRGBA_8888_ColorType)

plain, refracted = render(0), render(4)
assert refracted[50, 100, 3] == 0, 'Center must remain transparent to preserve foreground DOM'
assert refracted[0, 0, 3] == 0, 'Outside rounded shape must remain transparent'
assert np.all(refracted[15:85, 30:170, 3] == 0), 'Shader must never cover composer interior'
assert refracted[5, 100, 3] > 0, 'Bevel must produce visible pixels'
changed = np.any(plain[:, :, :3] != refracted[:, :, :3], axis=2)
count = int(np.count_nonzero(changed))
assert count > 500, 'Refraction must actually resample source pixels, not just draw a gradient'
print(f'PASS exact AGSL/SkSL compile + CPU raster: {count} displaced pixels; transparent center/outside; visible 10px bevel.')
print('Not an Android GPU execution, real WebView capture, visual parity or device test.')

# Regression: an adversarial foreground fills the ENTIRE rounded Composer,
# including its rim, with magenta. The outside background is solid green.
# Not one rendered lens pixel may sample the poisoned composer foreground.
poison = np.zeros((132, 232, 4), dtype=np.uint8)
poison[:] = [20, 200, 40, 255]
for y in range(132):
    for x in range(232):
        px, py = x + 0.5 - 16, y + 0.5 - 16
        qx, qy = abs(px - 100) - (100 - 28), abs(py - 50) - (50 - 28)
        distance = (max(qx, 0)**2 + max(qy, 0)**2)**0.5 + min(max(qx, qy), 0) - 28
        if distance <= 0:
            poison[y, x] = [255, 0, 255, 255]
image = skia.Image.fromarray(poison, colorType=skia.ColorType.kRGBA_8888_ColorType)
result = render(4)
visible = result[:, :, 3] > 8
assert np.count_nonzero(visible) > 500
assert int(result[:, :, 0][visible].max()) < 45, 'Own foreground leaked into native lens'
assert int(result[:, :, 2][visible].max()) < 65, 'Own controls leaked into native lens'
print('PASS0112 poison-source regression: no magenta foreground sampled anywhere on the visible lens; center transparent.')
