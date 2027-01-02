#!/usr/bin/env python3
"""Generate fake-camera fixtures for automated tests (Chromium --use-file-for-fake-video-capture).

Outputs (in e2e/fixtures/):
  person.png            full-body person on a plain wall (source photo, black shirt)
  solo_landscape.png     1280x720 landscape frame, one person centred (black shirt)
  solo_portrait.png      720x1280 upright frame, the person standing head to feet (outfit scan held upright, ADR-0038)
  duo_landscape.png      1280x720 landscape frame, two people: left = black shirt, right = red shirt
  solo_red_landscape.png 1280x720 landscape frame, the same person wearing a RED shirt
  solo_landscape.y4m     2 s @ 15 fps of solo_landscape with a slight sway
  solo_red_landscape.y4m 2 s @ 15 fps of solo_red_landscape with a slight sway
  duo_landscape.y4m      2 s @ 15 fps of duo_landscape with a slight sway
  crowd_landscape.y4m    2 s @ 15 fps of five people side by side (movement test page, ADR-0043: more than 4 people at once)
  far_landscape.y4m      2 s @ 15 fps of a small person far away in the middle: the pose model alone never finds them (person detector, ADR-0062)
  empty_room.png         1280x720 landscape frame of an empty room (wall, floor, door, picture; nobody in it)
  empty_room.y4m         2 s @ 15 fps of empty_room with light sensor noise (practice drones, ADR-0031)

The app is landscape-only (ADR-0033), so every clip is a landscape camera frame, as a phone held sideways
delivers. The duo's left person matches solo_landscape (black shirt) and the right person matches
solo_red_landscape (red shirt): scanning each solo clip as an outfit signature should let the game
tell the two people in the duo clip apart.

The source photo is MediaPipe's public test image `male_full_height_hands.jpg`
(downloaded from storage.googleapis.com on first run).
Requires: python3 + Pillow, ffmpeg.

`python3 scripts/make-test-video.py empty_room` (or any other fixture names) only (re)generates those.
"""
import math
import os
import random
import subprocess
import sys
import urllib.request

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT = os.path.join(ROOT, 'e2e', 'fixtures')
SRC_URL = 'https://storage.googleapis.com/mediapipe-assets/tasks/testdata/vision/male_full_height_hands.jpg'
WALL = (205, 203, 200)
FPS = 15
SECONDS = 2


def load_person():
    path = os.path.join(OUT, 'person.png')
    if not os.path.exists(path):
        print('[fixtures] downloading source photo ...')
        tmp = path + '.jpg'
        urllib.request.urlretrieve(SRC_URL, tmp)
        Image.open(tmp).convert('RGB').save(path)
        os.remove(tmp)
    return Image.open(path).convert('RGB')


def red_shirt(img):
    """Tint the dark shirt pixels in the torso band red (a second, visually distinct player)."""
    out = img.copy()
    px = out.load()
    w, h = out.size
    for y in range(int(h * 0.22), int(h * 0.52)):
        for x in range(w):
            r, g, b = px[x, y]
            if r + g + b < 150:
                px[x, y] = (min(255, 120 + r * 2), g // 2, b // 2)
    return out


def scaled(img, height):
    w = int(img.width * height / img.height)
    return img.resize((w, height), Image.LANCZOS)


def solo_frame(person, dx=0, red=False):
    W, H = 1280, 720
    frame = Image.new('RGB', (W, H), WALL)
    p = scaled(red_shirt(person) if red else person, 640)
    frame.paste(p, ((W - p.width) // 2 + dx, 50))
    return frame


def solo_portrait_frame(person, dx=0):
    W, H = 720, 1280
    frame = Image.new('RGB', (W, H), WALL)
    p = scaled(person, 1040)
    frame.paste(p, ((W - p.width) // 2 + dx, 160))
    return frame


def duo_frame(person, dx=0):
    W, H = 1280, 720
    frame = Image.new('RGB', (W, H), WALL)
    a = scaled(person, 640)
    b = scaled(red_shirt(person), 640)
    frame.paste(a, (230 + dx, 50))
    frame.paste(b, (W - 230 - b.width - dx, 50))
    return frame


def far_frame(person, dx=0):
    W, H = 1280, 720
    frame = Image.new('RGB', (W, H), WALL)
    p = scaled(person, 170)
    frame.paste(p, ((W - p.width) // 2 + dx, 290))
    return frame


def crowd_frame(person, dx=0):
    """Five people next to each other, every second one in red. The detector finds all five in
    every picture; with six, or with taller ones, it found only 3 or 4 at once."""
    W, H = 1280, 720
    frame = Image.new('RGB', (W, H), WALL)
    a = scaled(person, 560)
    b = scaled(red_shirt(person), 560)
    step = W // 5
    for i in range(5):
        p = b if i % 2 else a
        crop = p.crop(((p.width - min(p.width, step)) // 2, 0, (p.width + min(p.width, step)) // 2, p.height))
        frame.paste(crop, (i * step + (step - crop.width) // 2 + dx, 80))
    return frame


def empty_room_frame(seed=0):
    """An empty room: wall, floor, a door and a picture frame. Light per-frame noise like a real sensor."""
    from PIL import ImageDraw
    W, H = 1280, 720
    frame = Image.new('RGB', (W, H), WALL)
    d = ImageDraw.Draw(frame)
    d.rectangle([0, 560, W, H], fill=(150, 132, 112))          # floor
    d.rectangle([0, 552, W, 560], fill=(235, 233, 230))        # skirting board
    d.rectangle([840, 170, 990, 560], fill=(176, 160, 140))    # door
    d.rectangle([840, 170, 990, 560], outline=(120, 108, 96), width=6)
    d.ellipse([962, 360, 976, 374], fill=(90, 90, 90))         # door handle
    d.rectangle([220, 150, 460, 300], fill=(70, 96, 120), outline=(40, 40, 40), width=8)  # picture
    if seed:
        rng = random.Random(seed)
        px = frame.load()
        for _ in range(6000):
            x, y = rng.randrange(W), rng.randrange(H)
            r, g, b = px[x, y]
            k = rng.randint(-6, 6)
            px[x, y] = (max(0, min(255, r + k)), max(0, min(255, g + k)), max(0, min(255, b + k)))
    return frame


def write_y4m(frames, path):
    tmpdir = path + '.frames'
    os.makedirs(tmpdir, exist_ok=True)
    for i, f in enumerate(frames):
        f.save(os.path.join(tmpdir, f'{i:04d}.png'))
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-framerate', str(FPS), '-i',
                    os.path.join(tmpdir, '%04d.png'), '-pix_fmt', 'yuv420p', path], check=True)
    for f in os.listdir(tmpdir):
        os.remove(os.path.join(tmpdir, f))
    os.rmdir(tmpdir)


def main():
    os.makedirs(OUT, exist_ok=True)
    only = set(sys.argv[1:])
    n = FPS * SECONDS
    if not only or 'empty_room' in only:
        empty_room_frame().save(os.path.join(OUT, 'empty_room.png'))
        write_y4m([empty_room_frame(i + 1) for i in range(n)], os.path.join(OUT, 'empty_room.y4m'))
    if only and not (only - {'empty_room'}):
        return 0
    person = load_person()
    if not only or 'far_landscape' in only:
        write_y4m([far_frame(person, int(8 * math.sin(i / n * 6.283))) for i in range(n)], os.path.join(OUT, 'far_landscape.y4m'))
    if only and not (only - {'empty_room', 'far_landscape'}):
        return 0
    solo_frame(person).save(os.path.join(OUT, 'solo_landscape.png'))
    solo_frame(person, red=True).save(os.path.join(OUT, 'solo_red_landscape.png'))
    solo_portrait_frame(person).save(os.path.join(OUT, 'solo_portrait.png'))
    duo_frame(person).save(os.path.join(OUT, 'duo_landscape.png'))
    n = FPS * SECONDS
    sway = [int(8 * math.sin(i / n * 6.283)) for i in range(n)]
    write_y4m([solo_frame(person, d) for d in sway], os.path.join(OUT, 'solo_landscape.y4m'))
    write_y4m([solo_frame(person, d, red=True) for d in sway], os.path.join(OUT, 'solo_red_landscape.y4m'))
    write_y4m([solo_portrait_frame(person, d) for d in sway], os.path.join(OUT, 'solo_portrait.y4m'))
    write_y4m([duo_frame(person, d) for d in sway], os.path.join(OUT, 'duo_landscape.y4m'))
    write_y4m([crowd_frame(person, d) for d in sway], os.path.join(OUT, 'crowd_landscape.y4m'))
    for f in sorted(os.listdir(OUT)):
        print(f'[fixtures] {f}: {os.path.getsize(os.path.join(OUT, f)) / 1e6:.1f} MB')


if __name__ == '__main__':
    sys.exit(main())
