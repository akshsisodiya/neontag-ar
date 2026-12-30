"""Raw renders of figure.py and arena.py -> client/src/assets/lobby/*.webp, and tops.json beside this file. Usage: python3 pictures.py <raw folder> (numpy, Pillow).

lobby-<look>-<pose>   the figure with a hole where the top shows; the hole lets the colour below through
lobby-top-<pose>      the top as one grey picture for all looks: drawn over the scanned colour with "hard light", its alpha is the shape
lobby-grey-<pose>     somebody who has not scanned yet
lobby-arena           the background: night grade, haze by depth, out of focus behind the stage, a quiet light behind the heads
"""
import glob
import json
import os
import sys

import numpy as np
from PIL import Image, ImageFilter

RAW = sys.argv[1]
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '../../../client/src/assets/lobby')
os.makedirs(OUT, exist_ok=True)
total = 0
metrics = {}


def load(name):
    return np.asarray(Image.open(os.path.join(RAW, name)).convert('RGBA')).astype(float) / 255


def write(image, name, **options):
    global total
    path = os.path.join(OUT, name)
    image.save(path, method=6, **options)
    size = os.path.getsize(path)
    total += size
    print(name, image.size, size)


def save(a, name, quality, alpha_quality):
    """Full size of the render: 800 px for a figure of up to 270 px on a 3x phone."""
    image = Image.fromarray((np.clip(a, 0, 1) * 255 + 0.5).astype('uint8'), 'RGBA')
    image = image.convert('RGBa').filter(ImageFilter.UnsharpMask(0.8, 40, 0)).convert('RGBA')
    write(image, name, quality=quality, alpha_quality=alpha_quality)


def blur(a, r):
    return np.asarray(Image.fromarray((np.clip(a, 0, 1) * 255).astype('uint8')).filter(ImageFilter.GaussianBlur(r))).astype(float) / 255


def measure(name, alpha):
    """Top of the head as a part of the picture height."""
    metrics[name] = round(float(np.where(alpha.max(1) > 0.4)[0][0]) / alpha.shape[0], 4)


for f in sorted(glob.glob(os.path.join(RAW, '?-*-w.png'))):
    n = os.path.basename(f)[:-6]
    if not os.path.exists(os.path.join(RAW, n + '-m.png')):
        continue
    white, black, mask = load(n + '-w.png'), load(n + '-k.png'), load(n + '-m.png')
    a = mask[..., 3]
    measure(n, white[..., 3])
    b = white.copy()
    b[..., :3] = np.where((a > 0.02)[..., None], 0.72 * black[..., :3] + 0.28 * white[..., :3], white[..., :3])
    b[..., 3] = np.clip(white[..., 3] - a, 0, 1)
    b[..., 3][b[..., 3] < 0.02] = 0
    save(b, f'lobby-{n}.webp', 82, 80)

for pose in ('idle', 'ready'):
    white, black = load(f'top-{pose}-w.png'), load(f'top-{pose}-k.png')
    a = white[..., 3]
    d = white[..., :3].mean(-1) / 0.88
    shine = np.clip(black[..., :3].mean(-1) - 0.12, 0, 1)
    s = np.where(d < 1, 0.06 + 0.94 * d / 2, 0.5 + 0.5 * np.clip((d - 1) * 1.1, 0, 0.5)) + 0.5 * shine
    s = s + 0.20 * np.clip((a - blur(a, 5)) * 2, 0, 1) * a
    save(np.dstack([s, s, s, a]), f'lobby-top-{pose}.webp', 84, 95)

for raw, pose in (('grey', 'idle'), ('greyr', 'ready')):
    white = load(raw + '.png')
    measure('grey-' + pose, white[..., 3])
    save(white, f'lobby-grey-{pose}.webp', 82, 80)

picture = Image.open(os.path.join(RAW, 'arena.png')).convert('RGB')
mist = np.asarray(Image.open(os.path.join(RAW, 'arena-mist.png')).convert('L').resize(picture.size)).astype(float) / 255
k = picture.size[0] / 945  # pixels per unit; X, Y below = points of an 844x390 screen
A = np.asarray(picture).astype(float) / 255
B = np.asarray(picture.filter(ImageFilter.GaussianBlur(2.6 * k))).astype(float) / 255
M = blur(mist, 2.2 * k)
H, W = mist.shape
y, x = np.mgrid[0:H, 0:W]
X = (x / W - 0.5) * 945
Y = y / k - 23
f = np.clip((196 - Y) / 16, 0, 1)[..., None]
A = A * (1 - f) + B * f
mist = mist * (1 - f[..., 0]) + M * f[..., 0]
lamp = np.clip(B.max(-1) - 0.30, 0, 1) * (Y < 140) * (Y > 40) * (M < 0.6)
A = A**1.22 * 0.66
h = np.clip(mist * 1.12, 0, 0.93)[..., None]
A = A * (1 - h) + np.array([0.262, 0.322, 0.352]) * h
g = np.exp(-((X / 360) ** 2) - ((Y - 135) / 85) ** 2)[..., None] * np.clip((228 - Y) / 60, 0, 1)[..., None]
A = A + np.array([0.075, 0.098, 0.108]) * g
A = A + np.array([0.55, 0.62, 0.66]) * np.minimum(lamp * 3, 1)[..., None]
A = A * (1 - 0.50 * np.clip((np.hypot(X / 540, (Y - 215) / 330) - 0.58) / 0.6, 0, 1))[..., None]
A = A + np.random.RandomState(1).normal(0, 0.004, (H, W, 1))  # a little grain against bands
write(Image.fromarray((np.clip(A, 0, 1) * 255).astype('uint8')), 'lobby-arena.webp', quality=88)

with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'tops.json'), 'w') as out:
    json.dump(metrics, out, indent=1)
    out.write('\n')
print('total kB', total / 1000)
