"""G-code results (time, weight, filaments) and preview images."""
import base64
import re
import zipfile

from app.engine import gcode

ORCA = b"""; HEADER_BLOCK_START
; total layer number: 120
; max_z_height: 24.00
; HEADER_BLOCK_END
G28
T0
G1 X1 Y1 E1
; filament used [g] = 12.50, 0.00, 3.25
; estimated printing time (normal mode) = 1d 2h 3m 4s
; filament_type = PLA;PETG;PLA
"""


def test_stats_from_orca_gcode():
    st = gcode.stats_from_bytes(ORCA)
    assert st["seconds"] == 86400 + 2 * 3600 + 3 * 60 + 4
    assert st["grams"] == [12.5, 0.0, 3.25] and st["grams_total"] == 15.75
    assert st["layers"] == 120 and st["height"] == 24.0
    assert st["filament_type"] == ["PLA", "PETG", "PLA"]


def test_used_filaments():
    assert gcode.used_filaments(ORCA, 3) == [0, 2]  # slot 1 is loaded but unused
    # without weights the tool changes decide; T9 does not exist on a 4-tool printer
    assert gcode.used_filaments(b"T2\nG1 X1\nT0\nT9\n", 4) == [0, 2]
    assert gcode.used_filaments(b"G28\n", 4) == [0]


def test_thumbnail_goes_after_header_and_decodes_to_the_same_image():
    png = gcode.solid_png(48, 32, (10, 20, 30))
    out = gcode.insert_thumbnails(ORCA, [png])
    head, rest = out.split(b"; HEADER_BLOCK_END\n")
    block = re.search(rb"; thumbnail begin 48x32 (\d+)\n(.*?); thumbnail end\n", rest, re.DOTALL)
    b64 = block[2].replace(b"; ", b"").replace(b"\n", b"")
    assert int(block[1]) == len(b64) and base64.b64decode(b64) == png
    assert head == ORCA.split(b"; HEADER_BLOCK_END\n")[0] and rest.endswith(ORCA.split(b"; HEADER_BLOCK_END\n")[1])
    assert gcode.insert_thumbnails(out, [png]) == out  # never added twice
    assert gcode.insert_thumbnails(b"G28\n", [png]).endswith(b"G28\n")  # no header block: put in front


def test_rewrite_3mf_replaces_and_adds_without_losing_entries(tmp_path):
    src, dst = tmp_path / "a.3mf", tmp_path / "b.3mf"
    with zipfile.ZipFile(src, "w") as z:
        z.writestr("Metadata/plate_1.gcode", "G28")
        z.writestr("Metadata/plate_1.png", "old")
    gcode.rewrite_3mf(src, dst, {"Metadata/plate_1.png": b"new", "Metadata/extra.png": b"added"})
    with zipfile.ZipFile(dst) as z:
        assert sorted(z.namelist()) == ["Metadata/extra.png", "Metadata/plate_1.gcode", "Metadata/plate_1.png"]
        assert [z.read(n) for n in sorted(z.namelist())] == [b"added", b"G28", b"new"]


def test_bambu_header_time_and_footer_of_a_large_file():
    data = (b"; model printing time: 4m 31s; total estimated time: 10m 16s\n" + b"G1 X1\n" * 20000
            + b"; filament used [g] = 2.00\n")
    st = gcode.stats_from_bytes(data)
    assert (st["seconds"], st["grams"]) == (616, [2.0])
