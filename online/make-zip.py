# Packs online/release/MediQ-Online into Qdee-Online.zip (forward-slash paths: opens on Linux and Windows)
#   python online/make-zip.py
import os
import zipfile

base = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'release')
src = os.path.join(base, 'MediQ-Online')
out = os.path.join(base, 'Qdee-Online.zip')
if os.path.exists(out):
    os.remove(out)
with zipfile.ZipFile(out, 'w', zipfile.ZIP_DEFLATED) as z:
    for root, _, files in os.walk(src):
        for f in files:
            p = os.path.join(root, f)
            z.write(p, 'Qdee-Online/' + os.path.relpath(p, src).replace(os.sep, '/'))
names = zipfile.ZipFile(out).namelist()
print(os.path.getsize(out), 'bytes,', len(names), 'files')
print([n for n in names if '/track/' not in n])
