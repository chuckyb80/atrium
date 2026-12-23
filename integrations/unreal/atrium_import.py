# SPDX-License-Identifier: MIT
"""Builds an Unreal level from an Atrium export: the house, its lot, the sun and cameras.

Runs inside the Unreal Editor (5.8 or newer). Reads Atrium/scene.json and
Atrium/building.glb next to the .uproject. Running it again replaces only what it
made before; anything you added to the level yourself is left alone.
"""
import hashlib
import json
import os
import struct
import time

import unreal

ROOT = unreal.Paths.convert_relative_path_to_full(unreal.Paths.project_dir())
DATA = os.path.join(ROOT, "Atrium")
PACKAGE = "/Game/Atrium"
LEVEL = PACKAGE + "/House"
MODELS = PACKAGE + "/Model"
TAG = "Atrium"


def _read(name):
    with open(os.path.join(DATA, name), "rb") as f:
        return f.read()


def stamp():
    """Changes whenever Atrium exports something different."""
    return hashlib.sha256(_read("scene.json") + _read("building.glb") + _read_self()).hexdigest()


def _read_self():
    with open(os.path.abspath(__file__), "rb") as f:
        return f.read()


def is_current():
    try:
        return _read("built.txt").decode().strip() == stamp() and unreal.EditorAssetLibrary.does_asset_exist(LEVEL)
    except OSError:
        return False


def pieces():
    """How many separate pieces the model file holds."""
    glb = _read("building.glb")
    size = struct.unpack("<I", glb[12:16])[0]
    return sum("mesh" in n for n in json.loads(glb[20:20 + size].decode("utf-8"))["nodes"])


def _on_disk(asset):
    package = asset.get_outermost().get_name()
    return os.path.exists(os.path.join(ROOT, "Content", package[len("/Game/"):] + ".uasset"))


def _vec(p):
    return unreal.Vector(p[0], p[1], p[2])


def _look(at, target):
    return unreal.MathLibrary.find_look_at_rotation(_vec(at), _vec(target))


class Builder:
    def __init__(self):
        self.scene = json.loads(_read("scene.json").decode("utf-8"))
        if self.scene.get("format") != "atrium-unreal" or self.scene.get("version") != 1:
            raise RuntimeError("Atrium/scene.json is not an Atrium export this script can read.")
        self.actors = unreal.get_editor_subsystem(unreal.EditorActorSubsystem)
        self.levels = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
        self.report = {"warnings": []}
        # A new folder each time. Importing over a model that the editor still holds in memory
        # leaves pieces that it then refuses to save, and the house has holes the next time it opens.
        self.models = MODELS + "/" + time.strftime("Build_%Y%m%d_%H%M%S")

    # Level ---------------------------------------------------------------
    def open_level(self):
        if unreal.EditorAssetLibrary.does_asset_exist(LEVEL):
            self.levels.load_level(LEVEL)
            old = [a for a in self.actors.get_all_level_actors() if TAG in [str(t) for t in a.tags]]
            if old:
                self.actors.destroy_actors(old)
            self.report["replaced"] = len(old)
        else:
            self.levels.new_level(LEVEL)

    def own(self, actor, label, folder):
        actor.set_actor_label(label)
        actor.set_folder_path("Atrium/" + folder)
        actor.tags = list(actor.tags) + [TAG]
        return actor

    def spawn(self, cls, at, rot=None, label="", folder=""):
        a = self.actors.spawn_actor_from_class(cls, _vec(at), rot or unreal.Rotator())
        return self.own(a, label or cls.__name__, folder)

    # House ---------------------------------------------------------------
    def import_house(self):
        before = {a.get_path_name() for a in self.actors.get_all_level_actors()}
        source = unreal.InterchangeManager.create_source_data(os.path.join(DATA, self.scene["model"]))
        params = unreal.ImportAssetParameters()
        params.is_automated = True
        params.replace_existing = True
        ok = unreal.InterchangeManager.get_interchange_manager_scripted().import_scene(self.models, source, params)
        new = [a for a in self.actors.get_all_level_actors() if a.get_path_name() not in before]
        if not ok or not new:
            raise RuntimeError("Unreal could not import Atrium/building.glb. See the Output Log.")
        for a in new:
            a.set_folder_path("Atrium/House")
            a.tags = list(a.tags) + [TAG]
        # Walk on the real floors and through the real doorways, not rough boxes round them.
        for path in unreal.EditorAssetLibrary.list_assets(self.models):
            mesh = unreal.load_asset(path)
            if isinstance(mesh, unreal.StaticMesh):
                body = mesh.get_editor_property("body_setup")
                if body:
                    body.set_editor_property("collision_trace_flag", unreal.CollisionTraceFlag.CTF_USE_COMPLEX_AS_SIMPLE)
        self.check_size(new)
        self.house = new

    def save(self):
        unreal.EditorAssetLibrary.save_directory(PACKAGE)
        self.levels.save_current_level()
        meshes = [c.static_mesh for a in self.house for c in a.get_components_by_class(unreal.StaticMeshComponent)]
        saved, want = sum(bool(m) and _on_disk(m) for m in meshes), pieces()
        self.report.update(pieces=want, saved=saved)
        if saved != want:
            raise RuntimeError("Unreal saved %d of the %d pieces of the house. Close the project and open it again to rebuild." % (saved, want))
        # Only now is the previous model safe to remove.
        for old in unreal.EditorAssetLibrary.list_assets(MODELS, recursive=False, include_folder=True):
            if old.rstrip("/") != self.models:
                unreal.EditorAssetLibrary.delete_directory(old.rstrip("/"))

    def check_size(self, actors):
        lo, hi = [1e12] * 3, [-1e12] * 3
        meshes = 0
        for a in actors:
            for c in a.get_components_by_class(unreal.StaticMeshComponent):
                if not c.static_mesh:
                    continue
                meshes += 1
                centre, extent, _ = unreal.SystemLibrary.get_component_bounds(c)
                for i, (m, e) in enumerate(((centre.x, extent.x), (centre.y, extent.y), (centre.z, extent.z))):
                    lo[i], hi[i] = min(lo[i], m - e), max(hi[i], m + e)
        self.report.update(actors=len(actors), meshes=meshes, min=lo, max=hi)
        want = self.scene["bounds"]
        # Open doors swing up to a metre or so past the walls.
        off = max(max(abs(a - b) for a, b in zip(lo, want["min"])), max(abs(a - b) for a, b in zip(hi, want["max"])))
        self.report["off_cm"] = off
        if off > 160:
            self.warn("The house came in %.0f cm from where Atrium put it. Check its size and position." % off)

    # Ground and lot --------------------------------------------------------
    def material(self, name, rgb, roughness=0.95):
        path = PACKAGE + "/Materials"
        full = path + "/" + name
        if unreal.EditorAssetLibrary.does_asset_exist(full):
            return unreal.load_asset(full)  # kept, so your edits to it survive
        m = unreal.AssetToolsHelpers.get_asset_tools().create_asset(name, path, unreal.Material, unreal.MaterialFactoryNew())
        lib = unreal.MaterialEditingLibrary
        c = lib.create_material_expression(m, unreal.MaterialExpressionConstant3Vector, -350, 0)
        c.set_editor_property("constant", unreal.LinearColor(rgb[0], rgb[1], rgb[2], 1))
        lib.connect_material_property(c, "", unreal.MaterialProperty.MP_BASE_COLOR)
        r = lib.create_material_expression(m, unreal.MaterialExpressionConstant, -350, 200)
        r.set_editor_property("r", roughness)
        lib.connect_material_property(r, "", unreal.MaterialProperty.MP_ROUGHNESS)
        try:
            lib.recompile_material(m)
        except RuntimeError:
            pass  # no graphics card in this session; Unreal compiles it when the project opens
        return m

    def shape(self, mesh, at, rot, scale, material, label, folder, solid=True):
        a = self.spawn(unreal.StaticMeshActor, at, rot, label, folder)
        c = a.static_mesh_component
        c.set_static_mesh(unreal.load_asset("/Engine/BasicShapes/" + mesh))
        c.set_material(0, material)
        if not solid:
            c.set_collision_enabled(unreal.CollisionEnabled.NO_COLLISION)
        a.set_actor_scale3d(unreal.Vector(*scale))
        return a

    def strip(self, points, closed, width, material, label, lift):
        """A flat band along a line on the ground. One piece per side; short curve pieces join up."""
        pairs = list(zip(points, points[1:] + (points[:1] if closed else [])))
        for n, (p, q) in enumerate([x for x in pairs if x[0] != x[1]]):
            a, b = _vec(p), _vec(q)
            d = b - a
            mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, p[2] + lift]
            self.shape("Cube", mid, unreal.MathLibrary.make_rot_from_x(d), (d.length() / 100 + width / 100, width / 100, 0.04), material, "%s %d" % (label, n + 1), "Lot/" + label, solid=False)

    def ground(self):
        s = self.scene
        self.shape("Plane", [0, 0, s["ground"] - 1], unreal.Rotator(), (3000, 3000, 1), self.material("M_Ground", (0.07, 0.1, 0.035)), "Ground", "Lot")
        self.strip(s["lot"], True, 12, self.material("M_LotLine", (0.45, 0.03, 0.02)), "Lot line", 2)
        for f in s["features"]:
            m = self.material("M_Water", (0.02, 0.09, 0.16), 0.08) if f["water"] else self.material("M_SiteLine", (0.3, 0.28, 0.24))
            self.strip(f["points"], f["closed"], 80 if f["water"] and not f["closed"] else 10, m, f["name"][:40] or "Line", 1)

    # Light -----------------------------------------------------------------
    def light(self):
        t = self.scene["sun"]["towards"]
        rot = unreal.MathLibrary.make_rot_from_x(unreal.Vector(-t[0], -t[1], -t[2]))
        sun = self.spawn(unreal.DirectionalLight, [0, 0, 2000], rot, "Sun: " + self.scene["sun"]["label"], "Light")
        c = sun.light_component
        c.set_mobility(unreal.ComponentMobility.MOVABLE)
        c.set_editor_property("atmosphere_sun_light", True)
        self.spawn(unreal.SkyAtmosphere, [0, 0, 0], label="Sky", folder="Light")
        sky = self.spawn(unreal.SkyLight, [0, 0, 1500], label="Sky light", folder="Light")
        sky.light_component.set_mobility(unreal.ComponentMobility.MOVABLE)
        sky.light_component.set_editor_property("real_time_capture", True)
        self.spawn(unreal.ExponentialHeightFog, [0, 0, self.scene["ground"]], label="Haze", folder="Light")
        self.spawn(unreal.VolumetricCloud, [0, 0, 0], label="Clouds", folder="Light")
        f = sun.get_actor_forward_vector()
        self.report["sun_forward"] = [f.x, f.y, f.z]

    # Cameras ---------------------------------------------------------------
    def cameras(self):
        for cam in self.scene["cameras"]:
            a = self.spawn(unreal.CineCameraActor, cam["at"], _look(cam["at"], cam["look"]), cam["name"], "Cameras")
            c = a.get_cine_camera_component()
            c.set_editor_property("current_focal_length", cam["lens"])
            focus = c.get_editor_property("focus_settings")
            focus.set_editor_property("focus_method", unreal.CameraFocusMethod.DISABLE)
            c.set_editor_property("focus_settings", focus)
        s = self.scene["start"]
        self.spawn(unreal.PlayerStart, s["at"], _look(s["at"], s["look"]), "Start at the front door", "Cameras")
        first = self.scene["cameras"][0]
        view = unreal.get_editor_subsystem(unreal.UnrealEditorSubsystem)
        if view:
            view.set_level_viewport_camera_info(_vec(first["at"]), _look(first["at"], first["look"]))

    def warn(self, text):
        unreal.log_warning("Atrium: " + text)
        self.report["warnings"].append(text)

    def build(self):
        with unreal.ScopedSlowTask(6, "Building your house from Atrium") as task:
            task.make_dialog(False)
            for step in (self.open_level, self.import_house, self.ground, self.light, self.cameras, self.save):
                task.enter_progress_frame(1)
                step()
        self.report["total_actors"] = len([a for a in self.actors.get_all_level_actors() if TAG in [str(t) for t in a.tags]])
        with open(os.path.join(DATA, "import-report.json"), "w", encoding="utf-8") as f:
            json.dump(self.report, f, indent=1)
        with open(os.path.join(DATA, "built.txt"), "w", encoding="utf-8") as f:
            f.write(stamp())
        unreal.log("Atrium: the house is ready. Press Play to walk around.")
        return self.report


def build():
    return Builder().build()


if __name__ == "__main__":
    build()
