"""Generate the desktop and installer icons from the in-app SVG."""
from io import BytesIO
from pathlib import Path
import subprocess

from PIL import Image

root = Path(__file__).resolve().parents[1]
resources = root / "resources"
sizes = (16, 20, 24, 32, 40, 48, 64, 96, 128, 256)

# Render using the project's existing Node dependency, keeping one design source.
renderer = """
const { Resvg } = require('@resvg/resvg-js');
const svg = require('node:fs').readFileSync('resources/icon.svg');
const icon = new Resvg(svg, { fitTo: { mode: 'width', value: 1024 } });
process.stdout.write(icon.render().asPng());
"""
png = subprocess.check_output(["node", "-e", renderer], cwd=root)
with Image.open(BytesIO(png)) as image:
    image.save(resources / "icon.ico", sizes=[(s, s) for s in sizes])
(resources / "icon.png").write_bytes(png)
(root / "desktop" / "icon.ico").write_bytes((resources / "icon.ico").read_bytes())
