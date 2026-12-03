"""Slicer wrapper without the Orca engine: tiny made-up profiles and engine results."""
import json
import zipfile

import pytest

from app.engine import catalog, gcode, slicer
from app.engine.profiles import Library

U1 = catalog.MODELS["snapmaker_u1"]


@pytest.fixture(autouse=True)
def profiles(tmp_path, monkeypatch):
    root = tmp_path / "profiles"
    for kind, name, extra in (("machine", U1["machine"], {}),
                              ("process", U1["quality"]["standard"], {"layer_height": "0.2", "outer_wall_speed": "200"}),
                              ("process", U1["quality"]["fine"], {"layer_height": "0.12", "outer_wall_speed": "60"}),
                              ("filament", "Generic PLA", {}),
                              ("filament", "Generic PETG", {})):
        path = root / U1["vendor"] / kind / f"{name}.json"
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps({"name": name, **extra}))
    monkeypatch.setattr(slicer, "_library", Library(root))


def _job(tmp_path, model="snapmaker_u1", **kw):
    src = tmp_path / "part.stl"
    src.write_bytes(b"solid")
    (tmp_path / "w").mkdir(exist_ok=True)
    return slicer.SliceJob(source=src, source_name="Gehäuse (v2).stl", model_id=model, workdir=tmp_path / "w", **kw)


def _result(workdir, text="; filament used [g] = 4.5\n; total layer number: 10\n"):
    with zipfile.ZipFile(workdir / "result.gcode.3mf", "w") as z:
        z.writestr("Metadata/plate_1.gcode", text)


def _load(job, name):
    return json.loads((job.workdir / name).read_text())


def test_chosen_settings_reach_the_engine(tmp_path):
    job = _job(tmp_path, basic={"quality": "fine", "supports": "everywhere"}, advanced={"wall_loops": 5},
               filaments=["Generic PLA", "Generic PETG"])
    cmd = slicer.build_command(job)
    p = _load(job, "process.json")
    w = job.workdir
    assert cmd[cmd.index("--slice") + 1] == "0"
    assert cmd[cmd.index("--load-settings") + 1] == f"{w / 'machine.json'};{w / 'process.json'}"
    assert cmd[cmd.index("--load-filaments") + 1] == f"{w / 'filament_1.json'};{w / 'filament_2.json'}"
    assert (p["layer_height"], p["enable_support"], p["wall_loops"]) == ("0.12", "1", "5")
    assert cmd[-1].endswith("Gehaeuse_v2.stl") 
    assert [_load(job, f"{n}.json")["name"] for n in ("machine", "filament_1", "filament_2")] == [
        U1["machine"], "Generic PLA", "Generic PETG"]


def test_foreign_project_keeps_only_valid_design_settings(tmp_path):
    job = _job(tmp_path, use_creator=True, creator_foreign=True)
    job.source = tmp_path / "other.3mf"
    with zipfile.ZipFile(job.source, "w") as z:
        z.writestr("Metadata/project_settings.config",
                   json.dumps({"layer_height": "0.12", "wall_loops": "-1", "sparse_infill_density": "42%",
                               "outer_wall_speed": "9999"}))
    slicer.build_command(job)
    p = _load(job, "process.json")
    assert p["layer_height"] == "0.12" and p["sparse_infill_density"] == "42%"
    assert "wall_loops" not in p and p["outer_wall_speed"] == "60"  # "automatic" and machine speeds are dropped


@pytest.mark.parametrize("model,output", [("snapmaker_u1", "print.gcode"), ("bambu_p1s", "print.gcode.3mf")])
def test_result_is_packaged_for_the_printer(tmp_path, model, output):
    thumb = gcode.solid_png(8, 8)
    job = _job(tmp_path, model, thumbnail=thumb)
    _result(job.workdir)
    info = slicer.collect(job)
    assert (info["output"], info["grams_total"], info["layers"], info["used_filaments"]) == (output, 4.5, 10, [0])
    if output.endswith(".3mf"):
        with zipfile.ZipFile(job.workdir / output) as z:
            assert z.read("Metadata/plate_1.png") == thumb
    else:
        assert b"; thumbnail begin 8x8" in (job.workdir / output).read_bytes()


@pytest.mark.parametrize("log,code", [
    ("error: object is outside the print volume", "too_big"),
    ("error: nothing to be sliced", "nothing_to_slice"),
    ("gcode path conflicts found between WipeTower and a.stl", "tower_conflict"),
    ("segmentation fault", "slice_failed"),
])
def test_engine_failures_get_a_useful_code(tmp_path, log, code):
    with pytest.raises(slicer.SliceError) as e:
        slicer.collect(_job(tmp_path), 1, log)
    assert e.value.code == code


def test_the_requested_plate_is_collected(tmp_path):
    job = _job(tmp_path, plate=2)
    with zipfile.ZipFile(job.workdir / "result.gcode.3mf", "w") as z:
        for n in (1, 2):
            z.writestr(f"Metadata/plate_{n}.gcode", f"; total layer number: {n}0\n")
    info = slicer.collect(job)
    assert (info["plate"], info["layers"]) == (2, 20)
    assert b"total layer number: 20" in (job.workdir / info["output"]).read_bytes()


def test_engine_result_json_wins_over_the_log(tmp_path):
    job = _job(tmp_path)
    (job.workdir / "result.json").write_text(json.dumps({"error_string": "Nothing to be sliced"}))
    with pytest.raises(slicer.SliceError) as e:
        slicer.collect(job, 1, "error: something else")
    assert e.value.code == "nothing_to_slice"
