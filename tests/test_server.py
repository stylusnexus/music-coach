import base64
import contextlib
import json
import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
import server  # noqa: E402


class GearScanTest(unittest.TestCase):
    def test_finds_plugins_and_uninstalled_installers(self):
        with tempfile.TemporaryDirectory() as tmp:
            plugins = Path(tmp, "Components")
            (plugins / "Tape Echo v6.component").mkdir(parents=True)
            (plugins / "Triad Chorus v6.component").mkdir()
            samples = Path(tmp, "Samples")
            samples.mkdir()
            (samples / "surge.dmg").write_text("")
            (samples / "Organ.pkg").write_text("")
            (samples / "loops.zip").write_text("")
            (samples / "folder").mkdir()
            (samples / "folder" / "drums.zip").write_text("")
            gear = server.scan_gear([plugins, Path(tmp, "missing")], samples)
            self.assertEqual(gear["plugins"], ["Tape Echo v6", "Triad Chorus v6"])
            self.assertEqual(gear["installers"], ["Organ.pkg", "surge.dmg"])
            self.assertEqual(gear["zippedPacks"], ["drums.zip", "loops.zip"])
            self.assertTrue(gear["samplesMounted"])

    def test_unmounted_samples_drive(self):
        gear = server.scan_gear([], Path("/nonexistent/samples"))
        self.assertFalse(gear["samplesMounted"])
        self.assertEqual(gear["installers"], [])


class InstrumentSamplesTest(unittest.TestCase):
    def test_maps_file_names_to_sounding_notes(self):
        with tempfile.TemporaryDirectory() as tmp:
            for name in ["12 String Pluck 1 E3.wav", "Mini_MamaBass_A#-1.wav", "Mini_X_A2_0001.wav", "notes.txt"]:
                Path(tmp, name).write_text("")
            got = sorted(s["note"] for s in server.instrument_samples(Path(tmp), 2))
            self.assertEqual(got, [22, 57, 64])

    def test_missing_instruments_are_offered_under_their_stand_in_name(self):
        with tempfile.TemporaryDirectory() as tmp:
            Path(tmp, "Strings").mkdir()
            Path(tmp, "Strings", "C3.wav").write_text("")
            found = server.available_instruments(
                [{"id": "a", "label": "A", "dir": Path(tmp, "Strings"), "offset": 2},
                 {"id": "b", "label": "VP-330", "rel": "Missing", "offset": 2, "standIn": "Strings"},
                 {"id": "c", "label": "C", "rel": "Strings", "offset": 2}],
                roots=[Path(tmp)],
            )
            self.assertEqual([(f["id"], f["label"], f["recorded"]) for f in found],
                             [("a", "A", True), ("b", "Strings", False), ("c", "C", True)])
            self.assertEqual(found[0]["samples"][0]["note"], 60)


class LocalSamplesTest(unittest.TestCase):
    def test_local_paths_cannot_escape_the_samples_folder(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp, "Samples")
            (root / "Loops").mkdir(parents=True)
            (root / "Loops" / "a.wav").write_text("")
            Path(tmp, "secret.wav").write_text("")
            self.assertIsNotNone(server.local_sample_path("Loops/a.wav", root))
            self.assertIsNone(server.local_sample_path("../secret.wav", root))
            self.assertIsNone(server.local_sample_path("Loops/missing.wav", root))

    def test_drum_kit_offered_only_when_every_sound_exists(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for f in server.DRUM_KITS[0]["sounds"].values():
                (root / f).parent.mkdir(parents=True, exist_ok=True)
                (root / f).write_text("")
            self.assertEqual([k["id"] for k in server.available_drum_kits(root)], ["cr78"])

    def test_plugin_details_read_maker_and_kind(self):
        with tempfile.TemporaryDirectory() as tmp:
            comp = Path(tmp, "Tape Echo v6.component/Contents")
            comp.mkdir(parents=True)
            (comp / "Info.plist").write_bytes(plistlib.dumps(
                {"AudioComponents": [{"name": "IK Multimedia: Tape Echo", "type": "aufx"}]}))
            Path(tmp, "Broken.component").mkdir()
            got = server.plugin_details([Path(tmp)])
            self.assertEqual(got[0], {"name": "Broken", "maker": "Other", "kind": "effect"})
            self.assertEqual(got[1], {"name": "Tape Echo v6", "maker": "IK Multimedia", "kind": "effect"})


class SampleFoldersTest(unittest.TestCase):
    def test_any_folder_gives_loops_and_files_are_served_from_each_folder(self):
        with tempfile.TemporaryDirectory() as tmp:
            a, b = Path(tmp, "A"), Path(tmp, "My Loops")
            (a / "Vintage Synths/VP330 From Mars/SVC350 Loops/01. WAV").mkdir(parents=True)
            (a / "Vintage Synths/VP330 From Mars/SVC350 Loops/01. WAV/pad.wav").write_text("")
            (b / "sub").mkdir(parents=True)
            (b / "sub" / "hit.wav").write_text("")
            (b / "notes.txt").write_text("")
            groups = server.loop_files([a, b])
            self.assertEqual([(g["label"], g["files"]) for g in groups], [
                ("VP-330 string loops", ["Vintage Synths/VP330 From Mars/SVC350 Loops/01. WAV/pad.wav"]),
                ("sub", ["sub/hit.wav"]),
            ])
            self.assertEqual(server.local_sample_path("sub/hit.wav", [a, b]), (b / "sub/hit.wav").resolve())
            self.assertIsNone(server.local_sample_path("notes.txt", [a, b]))
            self.assertIsNone(server.local_sample_path("../A/Vintage Synths", [a, b]))


def make_files(root, *paths):
    for rel in paths:
        (root / rel).parent.mkdir(parents=True, exist_ok=True)
        (root / rel).write_text("")


class SamplePacksTest(unittest.TestCase):
    def packs(self, root, **kw):
        return {p["path"]: p for p in server.find_packs(root, **kw)}

    def test_kind_folders_are_not_packs_and_each_branch_is_one(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_files(root,
                       "Drum Machines/Rhythm Box/WAV/One Shots/Kick.wav",
                       "Drum Machines/Rhythm Box/WAV/Drum Loops 120 BPM/Clean/Rock.wav",
                       "Drum Machines/Beat Box/hit.mp3",
                       "Drum Machines/Beat Box/readme.txt")
            got = self.packs(root)
            self.assertEqual(sorted(got), ["Drum Machines/Beat Box", "Drum Machines/Rhythm Box"])
            box = got["Drum Machines/Rhythm Box"]
            # Its own format folders stay one pack, loops first.
            self.assertEqual(box["files"], ["Drum Machines/Rhythm Box/WAV/Drum Loops 120 BPM/Clean/Rock.wav",
                                            "Drum Machines/Rhythm Box/WAV/One Shots/Kick.wav"])
            self.assertEqual((box["label"], box["where"], box["loops"]), ("Rhythm Box", "Drum Machines", 1))

    def test_wrappers_are_passed_through_and_big_collections_split(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_files(root,
                       "Drums/Machines/Box One/a.wav", "Drums/Machines/Box One/b.wav",
                       "Drums/Machines/Box Two/a.wav", "Drums/Machines/Box Two/b.wav",
                       "Drums/Grooves/g.wav")
            self.assertEqual(sorted(self.packs(root)), ["Drums/Grooves", "Drums/Machines"])
            # Past the size limit a branch is a collection: each machine is its own pack.
            self.assertEqual(sorted(self.packs(root, big=3)), ["Drums/Grooves", "Drums/Machines/Box One", "Drums/Machines/Box Two"])
            make_files(root, "Only/Wrapper/Pack/a.wav")
            self.assertIn("Only/Wrapper/Pack", self.packs(root))

    def test_sounds_loose_in_a_folder_make_a_pack(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp, "My Sounds")
            make_files(root, "top.wav", "Kind/loose.wav", "Kind/Sub/x.wav")
            got = self.packs(root)
            self.assertEqual(got[""]["files"], ["top.wav"])
            self.assertEqual(got[""]["label"], "My Sounds")
            self.assertEqual(got["Kind"]["files"], ["Kind/loose.wav", "Kind/Sub/x.wav"])

    def test_sections_are_guessed_from_plain_words(self):
        guess = server.guess_section
        self.assertEqual(guess(Path("Drum Machines/Rhythm Box")), "Drums")
        self.assertEqual(guess(Path("Guitars and Bass/Soundtrack Loops Funk and Disco Basses WAV")), "Bass")
        self.assertEqual(guess(Path("Guitars and Bass/Soundtrack Loops Upbeat Funky Guitars WAV")), "Strings")
        self.assertEqual(guess(Path("Vintage Synths/Some Pack")), "Keys")
        self.assertEqual(guess(Path("Loops/Soundtrack_Loops_Deep_Ambient_WAV")), "Texture")
        self.assertEqual(guess(Path("Stuff/Drum Pad Hits")), "Drums")
        self.assertEqual(guess(Path("Misc/Things From Mars")), "Other")

    def test_lesson_packs_stay_and_are_not_listed_twice(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            loops = "Drum Machines/Minipops Snacks From Mars/WAV/01. Loops/"
            make_files(root, loops + "Can Ballad.wav", "Drum Machines/Minipops Snacks From Mars/WAV/02. One Hits/BD.wav",
                       "Drum Machines/Other Box/k.wav")
            groups = server.loop_files(root)
            self.assertEqual(groups[0], {"label": "Minipops drum loops", "files": [loops + "Can Ballad.wav"], "known": True})
            by_label = {g["label"]: g for g in groups}
            self.assertEqual(by_label["Minipops Snacks From Mars"]["files"],
                             ["Drum Machines/Minipops Snacks From Mars/WAV/02. One Hits/BD.wav"])
            self.assertEqual(by_label["Other Box"]["section"], "Drums")

    def test_moved_and_hidden_packs(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_files(root, "Kinds/Box A/a.wav", "Kinds/Box B/b.wav")
            a, b = str(root / "Kinds/Box A"), str(root / "Kinds/Box B")
            prefs = server.change_prefs({"op": "pack", "path": a, "section": "Bass"}, server.clean_prefs({}))
            prefs = server.change_prefs({"op": "pack", "path": b, "section": "hidden"}, prefs)
            self.assertEqual([(g["label"], g["section"]) for g in server.loop_files(root, prefs=prefs)], [("Box A", "Bass")])
            listed = {p["label"]: p for p in server.pack_list(root, prefs)}
            self.assertEqual((listed["Box A"]["guess"], listed["Box B"]["hidden"]), ("Other", True))
            # Back to the guess, and nothing but a real section or "hidden" is kept.
            prefs = server.change_prefs({"op": "pack", "path": a, "section": ""}, prefs)
            prefs = server.change_prefs({"op": "pack", "path": a, "section": "Kazoo"}, prefs)
            self.assertEqual(prefs["packs"], {b: "hidden"})
            self.assertEqual(server.clean_prefs({"packs": {"relative": "Bass", "/x": "Drums"}})["packs"], {"/x": "Drums"})


class FindLoopsTest(unittest.TestCase):
    def test_every_word_must_match_the_pack_or_the_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            make_files(root, "Kinds/Rhythm Box/Loops/Rock 120.wav", "Kinds/Rhythm Box/Loops/Waltz 90.wav", "Kinds/Other/Rock.wav")
            got = server.find_loops("rhythm rock", root)
            self.assertEqual([(f["label"], f["file"]) for f in got], [("Rhythm Box", "Kinds/Rhythm Box/Loops/Rock 120.wav")])
            self.assertEqual(len(server.find_loops("rock", root)), 2)
            self.assertEqual(server.find_loops("  ", root), [])
            self.assertEqual(len(server.find_loops("wav", root, limit=1)), 1)


@unittest.skipUnless(shutil.which("afconvert"), "afconvert comes with macOS")
class WavCopyTest(unittest.TestCase):
    def test_afconvert_makes_a_wav_and_leaves_the_original(self):
        with tempfile.TemporaryDirectory() as tmp:
            src, aiff = Path(tmp, "tone.wav"), Path(tmp, "tone.aif")
            with wave.open(str(src), "wb") as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(44100)
                w.writeframes(b"\x00\x10" * 4410)
            subprocess.run(["afconvert", "-f", "AIFF", "-d", "BEI16", str(src), str(aiff)], check=True)
            before = aiff.read_bytes()
            copy = Path(tmp, "copies", "tone.wav")
            self.assertTrue(server.make_wav_copy(aiff, copy))
            self.assertEqual(copy.read_bytes()[:4], b"RIFF")
            self.assertEqual(aiff.read_bytes(), before)
            self.assertEqual(list(copy.parent.iterdir()), [copy])  # no half-written file left


class UpdateCheckTest(unittest.TestCase):
    def release(self, tag, **extra):
        page = f"https://github.com/stylusnexus/music-coach/releases/tag/{tag}"
        zip_url = f"https://github.com/stylusnexus/music-coach/releases/download/{tag}/Music.Coach.zip"
        return {"tag_name": tag, "html_url": page,
                "assets": [{"name": "Music-Coach-x.zip", "browser_download_url": "https://x"}, {"name": "Music.Coach.zip", "browser_download_url": zip_url}], **extra}

    def test_a_newer_release_gives_its_page_and_zip(self):
        got = server.check_for_update("0.6.0", lambda: self.release("v0.10.0"))
        self.assertEqual((got["latest"], got["newer"]), ("0.10.0", True))  # 10 is newer than 6, not older
        self.assertTrue(got["download"].endswith("/v0.10.0/Music.Coach.zip"))
        self.assertTrue(got["page"].endswith("/tag/v0.10.0"))

    def test_the_same_or_an_older_release_is_not_newer(self):
        self.assertFalse(server.check_for_update("0.6.0", lambda: self.release("v0.6.0"))["newer"])
        self.assertFalse(server.check_for_update("0.6.1", lambda: self.release("v0.6.0"))["newer"])

    def test_links_come_from_the_version_not_from_githubs_answer(self):
        bad = self.release("v0.7.0", html_url="https://github.com/stylusnexus/music-coach/releases/../../../other/repo")
        bad["assets"] = [{"name": "Music.Coach.zip", "browser_download_url": "https://evil.example/Music.Coach.zip"}]
        got = server.check_for_update("0.6.0", lambda: bad)
        self.assertEqual(got["page"], server.RELEASES_PAGE + "tag/v0.7.0")
        self.assertEqual(got["download"], server.RELEASES_PAGE + "download/v0.7.0/Music.Coach.zip")
        # No zip listed yet (the release is still being built): no download link.
        self.assertEqual(server.check_for_update("0.6.0", lambda: {"tag_name": "v0.7.0", "html_url": None, "assets": 5})["download"], "")

    def test_no_connection_or_a_strange_answer_says_so(self):
        def offline():
            raise urllib.error.URLError("no internet")
        self.assertIn("Couldn't reach GitHub", server.check_for_update("0.6.0", offline)["error"])
        self.assertIn("didn't say", server.check_for_update("0.6.0", lambda: {"tag_name": "latest"})["error"])
        self.assertIn("didn't say", server.check_for_update("0.6.0", lambda: [])["error"])

        def status(code):
            def fail():
                raise urllib.error.HTTPError(server.RELEASES_API, code, "x", {}, None)
            return fail
        self.assertIn("busy", server.check_for_update("0.6.0", status(403))["error"])
        self.assertIn("No version", server.check_for_update("0.6.0", status(404))["error"])

        def cut_off():
            raise server.http.client.IncompleteRead(b"")
        self.assertIn("Couldn't reach GitHub", server.check_for_update("0.6.0", cut_off)["error"])


class SavedPacksTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.saved = server.DATA, server.LOCAL_SAMPLES, server.SAMPLES_DIR
        server.DATA = Path(self.tmp.name, "data")
        server.LOCAL_SAMPLES = Path(self.tmp.name, "Samples")
        server.SAMPLES_DIR = Path(self.tmp.name, "Drive")
        make_files(server.LOCAL_SAMPLES, "Kinds/Box A/a.wav", "Kinds/Box B/b.wav")

    def tearDown(self):
        server.DATA, server.LOCAL_SAMPLES, server.SAMPLES_DIR = self.saved
        self.tmp.cleanup()

    def test_the_list_is_saved_and_only_changes_when_looked_through_again(self):
        local = str(server.LOCAL_SAMPLES)
        self.assertEqual(server.loop_files(), [])  # not looked through yet
        server.scan_folders([local])
        self.assertEqual([g["label"] for g in server.loop_files()], ["Box A", "Box B"])
        make_files(server.LOCAL_SAMPLES, "Kinds/Box C/c.wav")
        self.assertEqual(len(server.loop_files()), 2)  # new files wait for Refresh
        server.scan_folders([local])
        self.assertEqual(len(server.loop_files()), 3)

    def test_an_unplugged_folder_keeps_its_list_and_a_removed_one_loses_it(self):
        local = str(server.LOCAL_SAMPLES)
        server.scan_folders([local])
        moved = server.LOCAL_SAMPLES.with_name("Unplugged")
        server.LOCAL_SAMPLES.rename(moved)
        server.scan_folders([local])
        self.assertEqual(len(server.saved_packs()[local]["packs"]), 2)
        self.assertEqual(server.loop_files(), [])  # not connected: nothing to play
        moved.rename(server.LOCAL_SAMPLES)
        prefs = server.change_prefs({"op": "removeFolder", "path": local}, server.load_prefs())
        server.write_json(server.DATA / "gear.json", prefs)
        server.scan_folders([])
        self.assertEqual(server.saved_packs(), {})


class GearPrefsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.saved = server.DATA, server.LOCAL_SAMPLES, server.SAMPLES_DIR
        server.DATA = Path(self.tmp.name, "data")
        server.LOCAL_SAMPLES = Path(self.tmp.name, "Samples")
        server.SAMPLES_DIR = Path("/Volumes/NotMountedNow/Samples")
        server.LOCAL_SAMPLES.mkdir()

    def tearDown(self):
        server.DATA, server.LOCAL_SAMPLES, server.SAMPLES_DIR = self.saved
        self.tmp.cleanup()

    def test_existing_setup_carries_over_once_including_an_unplugged_drive(self):
        server.DATA.mkdir()
        (server.DATA / "progress.json").write_text("{}")
        prefs = server.load_prefs()
        self.assertEqual(prefs["folders"], [str(server.LOCAL_SAMPLES), "/Volumes/NotMountedNow/Samples"])
        self.assertTrue(prefs["setupDone"])
        # Made once: later runs read the file and never re-derive it.
        server.write_json(server.DATA / "gear.json", {**prefs, "folders": []})
        self.assertEqual(server.load_prefs()["folders"], [])

    def test_an_unreadable_file_is_kept_aside_not_written_over(self):
        server.DATA.mkdir()
        (server.DATA / "progress.json").write_text("{}")
        (server.DATA / "gear.json").write_text('{"folders": ["/x",],}')
        prefs = server.load_prefs()
        self.assertTrue(prefs["setupDone"])  # an existing user: no welcome
        broken = list(server.DATA.glob("gear.json.broken-*"))
        self.assertEqual(len(broken), 1)
        self.assertEqual(broken[0].read_text(), '{"folders": ["/x",],}')

    def test_a_new_user_starts_with_only_folders_that_exist(self):
        prefs = server.load_prefs()
        self.assertEqual(prefs["folders"], [str(server.LOCAL_SAMPLES)])
        self.assertFalse(prefs["setupDone"])

    def test_prefs_are_cleaned(self):
        got = server.clean_prefs({
            "folders": ["relative/path", "/a/", "/a"],
            "added": [{"name": " MPK  Mini ", "tag": "keyboard"}, {"name": "mpk mini"}, {"name": "X", "tag": "bogus", "kind": "plugin"}, "junk"],
            "hidden": ["B", "A", "A", 3],
        })
        self.assertEqual(got["folders"], ["/a"])
        self.assertEqual(got["added"], [
            {"name": "MPK Mini", "tag": "keyboard", "kind": "hardware"},
            {"name": "X", "tag": "", "kind": "plugin"},
        ])
        self.assertEqual(got["hidden"], ["A", "B"])

    def test_what_you_say_a_plugin_is_is_kept_and_checked(self):
        prefs = server.clean_prefs({"slots": {"Zorbo": "bass", "Bad": "toaster"}})
        self.assertEqual(prefs["slots"], {"Zorbo": "bass"})
        prefs = server.change_prefs({"op": "slot", "name": "Room Maker", "slot": "echo"}, prefs)
        self.assertEqual(prefs["slots"], {"Zorbo": "bass", "Room Maker": "echo"})
        prefs = server.change_prefs({"op": "slot", "name": "Zorbo", "slot": ""}, prefs)
        self.assertEqual(prefs["slots"], {"Room Maker": "echo"})

    def test_headphones_get_no_tag(self):
        self.assertEqual(server.rule_tag("Sony MDR-7506 headphones"), "")
        self.assertEqual(server.rule_tag("Akai MPK Mini"), "keyboard")

    def test_tags_from_names(self):
        self.assertEqual(server.rule_tag("Akai MPK Mini"), "keyboard")
        self.assertEqual(server.rule_tag("Shure SM58"), "microphone")
        self.assertEqual(server.rule_tag("Studio headphones"), "")
        self.assertEqual(server.rule_tag("Moog Etherwave theremin"), "")
        self.assertIsNone(server.rule_tag("Hypnus"))


@contextlib.contextmanager
def fake_ai(models, redirect=None, error=None):
    """A stand-in AI server on a free port; gives its address ending /v1."""

    class Fake(BaseHTTPRequestHandler):
        def do_GET(self):
            if error:
                self.send_response(error)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            if redirect:
                self.send_response(302)
                self.send_header("Location", redirect)
                self.end_headers()
                return
            data = json.dumps({"data": models}).encode()
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args):
            pass

    httpd = ThreadingHTTPServer(("127.0.0.1", 0), Fake)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    try:
        yield f"http://127.0.0.1:{httpd.server_address[1]}/v1"
    finally:
        httpd.shutdown()
        httpd.server_close()


class CoachSettingsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.saved = server.DATA
        server.DATA = Path(self.tmp.name)

    def tearDown(self):
        server.DATA = self.saved
        self.tmp.cleanup()

    def test_nothing_saved_or_the_old_local_choice_means_lm_studio(self):
        want = {"provider": "other", "model": "", "baseUrl": server.lmstudio_address(), "apiKey": ""}
        self.assertEqual(server.coach_settings(), want)
        server.write_json(server.DATA / "coach.json", {"provider": "local", "model": "gpt-x", "baseUrl": "", "apiKey": "sk-old"})
        self.assertEqual(server.coach_settings(), want)

    def test_old_local_choice_picks_a_loaded_model_and_keeps_structured_replies(self):
        server.write_json(server.DATA / "coach.json", {"provider": "local"})
        sent = {}

        def fake_post(url, payload, headers, label, timeout):
            sent.update(url=url, payload=payload, headers=headers)
            return {"choices": [{"message": {"content": "{}"}}]}

        saved = server.post_json, server.LMSTUDIO_URL, server.LMSTUDIO_MODEL
        with fake_ai([{"id": "phonon-40m"}, {"id": "text-embedding-x"}, {"id": "qwen3"}]) as base:
            server.post_json, server.LMSTUDIO_URL, server.LMSTUDIO_MODEL = fake_post, base[: -len("/v1")], ""
            try:
                self.assertTrue(server.coach_ready(server.coach_settings()))
                _, model = server.complete("s", "u", 10, 0, schema={"type": "object"})
            finally:
                server.post_json, server.LMSTUDIO_URL, server.LMSTUDIO_MODEL = saved
        self.assertEqual(model, "qwen3")
        self.assertEqual(sent["url"], base + "/chat/completions")
        self.assertEqual(sent["payload"]["response_format"]["type"], "json_schema")
        self.assertEqual(sent["headers"], {})

    def test_openai_preset_and_retired_saved_models_use_gpt_6_luna(self):
        config = server.DATA / "coach.json"
        for saved, expected in (
            ("", "gpt-6-luna"),
            ("gpt-5-nano", "gpt-6-luna"),
            ("gpt-5-nano-2025-08-07", "gpt-6-luna"),
            ("another-model", "another-model"),
        ):
            with self.subTest(saved=saved):
                server.write_json(config, {"provider": "openai", "model": saved, "apiKey": "sk-test"}, private=True)
                with mock.patch.object(server, "post_json", return_value={
                    "choices": [{"message": {"content": "reply"}}],
                }) as post:
                    _, model = server.complete("s", "u", 10, 0)
                self.assertEqual(model, expected)
                self.assertEqual(post.call_args.args[1]["model"], expected)
                self.assertEqual(server.saved_coach()["model"], saved)
                shown = server.public_coach(server.coach_settings())
                self.assertEqual(shown["defaults"]["openai"], "gpt-6-luna")
                self.assertEqual(shown["model"], expected if saved else "")

    def test_only_the_openai_preset_replaces_retired_model_names(self):
        for provider, expected in (("openai", "gpt-6-luna"), ("other", "gpt-5-nano")):
            with self.subTest(provider=provider):
                settings = server.save_coach({
                    "provider": provider,
                    "model": "gpt-5-nano",
                    "baseUrl": "http://localhost:1234/v1",
                })
                self.assertEqual(settings["model"], expected)
                self.assertEqual(server.saved_coach()["model"], expected)
                self.assertEqual(server.coach_settings()["model"], expected)

    def test_an_address_on_this_mac_is_ready_only_while_it_answers(self):
        settings = {"provider": "other", "model": "m", "baseUrl": "http://127.0.0.1:9/v1", "apiKey": ""}
        self.assertFalse(server.coach_ready(settings))
        self.assertTrue(server.coach_ready({**settings, "baseUrl": "https://example.com/v1"}))

    def test_key_is_private_and_never_follows_a_new_address(self):
        server.save_coach({"provider": "openai", "apiKey": "sk-test"})
        self.assertEqual(oct((server.DATA / "coach.json").stat().st_mode & 0o777), "0o600")
        shown = server.public_coach(server.coach_settings())
        self.assertTrue(shown["hasKey"])
        self.assertNotIn("sk-test", json.dumps(shown))
        server.save_coach({"provider": "openai", "model": "gpt-x"})  # same service: key kept
        self.assertEqual(server.coach_settings()["apiKey"], "sk-test")
        server.save_coach({"provider": "other", "baseUrl": "https://example.com/v1"})  # new address: key dropped
        self.assertEqual(server.coach_settings()["apiKey"], "")
        with self.assertRaises(ValueError):
            server.save_coach({"provider": "other", "baseUrl": "file:///etc"})

    def test_no_key_says_how_to_add_one(self):
        server.save_coach({"provider": "anthropic"})
        with self.assertRaises(server.CoachOff) as caught:
            server.complete("s", "u", 10, 0)
        self.assertIn("Anthropic API key", str(caught.exception))


class LocalAddressTest(unittest.TestCase):
    def test_an_error_answer_is_not_ready(self):
        for code in (401, 404):
            with fake_ai([], error=code) as base:
                for model in ("", "m"):
                    settings = {"provider": "other", "model": model, "baseUrl": base, "apiKey": ""}
                    self.assertFalse(server.coach_ready(settings))

    def test_lm_studio_on_another_machine_still_has_its_model_picked(self):
        remote = "http://studio.example:1234"
        asked, sent = [], {}
        saved = server.local_models, server.post_json, server.LMSTUDIO_URL, server.LMSTUDIO_MODEL, server.DATA
        server.local_models = lambda base, key="", timeout=3: asked.append(base) or [{"id": "qwen3"}]
        server.post_json = lambda url, payload, *a: sent.update(payload) or {"choices": [{"message": {}}]}
        server.LMSTUDIO_URL, server.LMSTUDIO_MODEL = remote, ""
        try:
            with tempfile.TemporaryDirectory() as tmp:
                server.DATA = Path(tmp)
                self.assertTrue(server.coach_ready(server.coach_settings()))
                server.complete("s", "u", 10, 0)
                server.local_models = lambda *a, **k: None
                self.assertFalse(server.coach_ready(server.coach_settings()))
        finally:
            server.local_models, server.post_json, server.LMSTUDIO_URL, server.LMSTUDIO_MODEL, server.DATA = saved
        self.assertEqual(asked, [remote + "/v1"] * 2)
        self.assertEqual(sent["model"], "qwen3")


class FindLocalAiTest(unittest.TestCase):
    def test_lists_chat_models_and_names_ollama_only_when_it_is(self):
        models = [{"id": "phonon-40m"}, {"id": "whisper-1"}, {"id": "tts-1"}, {"id": "nomic-embed"}]
        with fake_ai(models + [{"id": "llama3", "owned_by": "library"}]) as ollama, \
                fake_ai(models + [{"id": "qwen3"}]) as other, fake_ai(models) as speech_only:
            got = server.find_local_ai(
                [(None, ollama), (None, other), ("oMLX", speech_only), ("Bionic", "http://127.0.0.1:9/v1")]
            )
        self.assertEqual(got, [
            {"name": "Ollama", "baseUrl": ollama, "models": ["llama3"]},
            {"name": "Local model server", "baseUrl": other, "models": ["qwen3"]},
        ])

    def test_does_not_follow_a_redirect(self):
        with fake_ai([{"id": "qwen3"}]) as target, fake_ai([], redirect=target + "/models") as base:
            self.assertEqual(server.find_local_ai([("Bionic", base)]), [])

    def test_looks_only_at_this_mac_and_reads_bionics_port(self):
        saved = server.BIONIC_CONFIG, server.LMSTUDIO_URL
        with tempfile.TemporaryDirectory() as tmp:
            server.BIONIC_CONFIG = Path(tmp, "config.json")
            server.LMSTUDIO_URL = "http://elsewhere.example:1234"
            try:
                self.assertEqual(server.local_candidates()[0], ("Bionic", "http://localhost:1235/v1"))
                server.BIONIC_CONFIG.write_text('{"port": 4321}')
                got = server.local_candidates()
            finally:
                server.BIONIC_CONFIG, server.LMSTUDIO_URL = saved
        self.assertEqual(got[0], ("Bionic", "http://localhost:4321/v1"))
        self.assertTrue(all(server.is_loopback(base) for _, base in got))


class CoachGoalTest(unittest.TestCase):
    def test_the_goal_follows_the_learner_not_one_band(self):
        seen = {}

        def fake(system, user, max_tokens, temperature, schema=None, timeout=120):
            seen["system"] = system
            return {"content": "ok"}, "m"

        saved = server.complete
        server.complete = fake
        try:
            server.ask_coach("q", "", [], goal="music in the styles they picked: Punk.")
            self.assertIn("Their first goal is music in the styles they picked: Punk.", seen["system"])
            server.ask_coach("q", "", [])
            self.assertIn(server.DEFAULT_GOAL, seen["system"])
            self.assertNotIn("Durutti", seen["system"])
        finally:
            server.complete = saved


class CompareTakesTest(unittest.TestCase):
    def test_the_model_writes_words_and_never_scores(self):
        seen = {}

        def fake(system, user, max_tokens, temperature, schema=None, timeout=120):
            seen["system"] = system
            return {"content": '{"improved": "You land the changes on the beat now.", "slipped": "", "next_step": "Hold the last chord to the bar line."}'}, "m"

        saved = server.complete
        server.complete = fake
        try:
            take = lambda n, s: {"take": n, "metrics": {"bpm": 90}, "report": {"scorecard": {"timing": {"score": s, "evidence": "e"}}}}
            status, body = server.compare_takes("Four chords", take(1, 4), take(3, 8))
        finally:
            server.complete = saved
        self.assertEqual(status, 200)
        self.assertEqual(body["comparison"]["next_step"], "Hold the last chord to the bar line.")
        self.assertIn("Take A (take 1)", seen["system"])
        self.assertIn("4/10", seen["system"])


class VersionTest(unittest.TestCase):
    def test_version_from_source_or_the_packaged_app(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.assertIsNone(server.app_version(root))
            (root / "VERSION").write_text("0.2.0\n")
            self.assertEqual(server.app_version(root), "0.2.0")
            (root / "package.json").write_text('{"name": "music-coach", "version": "0.3.0"}')
            self.assertEqual(server.app_version(root), "0.3.0")


class TakeReportTest(unittest.TestCase):
    CARD = server.clean_scorecard({
        "chords": {"score": 6, "evidence": "6 of 8"},
        "timing": {"score": None, "evidence": "Fewer than 2 changes."},
        "feel": {"score": 7, "evidence": "range 30"},
        "sound": {"score": 12, "evidence": "matches"},
        "ending": {"score": True, "evidence": "x"},
    })

    def report(self, **overrides):
        base = {
            "overall": 7,
            "overall_why": "Clean ending.",
            "worked": ["6 of 8 bars matched the chart.", "Stopped on the bar line."],
            "one_change": "Change to F on the 1.",
            "objective": "Play bars 3-4 on time.",
        }
        base.update(overrides)
        return base

    def test_scorecard_comes_from_the_app_and_is_checked(self):
        self.assertEqual(self.CARD["chords"]["score"], 6)
        self.assertIsNone(self.CARD["timing"]["score"])
        self.assertEqual(self.CARD["sound"]["score"], 10)  # clamped
        self.assertIsNone(self.CARD["ending"]["score"])  # not a number
        got = server.clean_report(self.report(scorecard={"chords": {"score": 1}}), self.CARD)
        self.assertEqual(got["scorecard"], self.CARD)  # the model cannot overwrite it

    def test_overall_is_clamped_and_wins_capped_at_two(self):
        got = server.clean_report(self.report(overall=14, worked=["a", "b", "c"]), self.CARD)
        self.assertEqual(got["overall"], 10)
        self.assertEqual(got["worked"], ["a", "b"])

    def test_reads_the_report_wherever_lm_studio_put_it(self):
        self.assertEqual(server.report_json({"content": '{"overall": 5}'}), {"overall": 5})
        self.assertEqual(server.report_json({"content": "", "reasoning_content": '{"overall": 6}'}), {"overall": 6})
        self.assertEqual(server.report_json({"content": '<think>x</think>\n```json\n{"overall": 7}\n```'}), {"overall": 7})
        with self.assertRaises(ValueError):
            server.report_json({"content": "no json here"})

    def test_rejects_a_report_without_two_wins(self):
        with self.assertRaises(ValueError):
            server.clean_report(self.report(worked=["only one"]), self.CARD)


class HelpersTest(unittest.TestCase):
    def test_strips_model_thinking(self):
        self.assertEqual(server.strip_thinking("<think>hmm</think>\nPlay Em."), "Play Em.")
        self.assertEqual(server.strip_thinking("cut off reasoning</think>Answer"), "Answer")
        self.assertEqual(server.strip_thinking("Plain answer"), "Plain answer")
        self.assertEqual(server.strip_thinking("<think>ran out of tokens mid-thought"), "")

    def test_picks_a_chat_model(self):
        self.assertEqual(server.pick_model(["mxbai-embed", "qwen3-coder", "qwen3-27b"]), "qwen3-27b")
        self.assertEqual(server.pick_model(["text-embedding-x", "qwen3-coder"]), "qwen3-coder")
        self.assertIsNone(server.pick_model(["text-embedding-x"]))

    def test_sketch_names_cannot_escape(self):
        self.assertEqual(server.safe_sketch_name("../../etc/passwd"), "passwd")
        self.assertEqual(server.safe_sketch_name("Em C G D 95bpm"), "Em C G D 95bpm")
        self.assertEqual(server.safe_sketch_name("///"), "sketch")


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        server.DATA = Path(cls.tmp.name, "data")
        server.SKETCHES = Path(cls.tmp.name, "sketches")
        server.LMSTUDIO_URL = "http://127.0.0.1:9"  # nothing listens here
        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.base = f"http://127.0.0.1:{cls.httpd.server_address[1]}"
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.tmp.cleanup()

    def call(self, path, body=None):
        req = urllib.request.Request(
            self.base + path,
            data=json.dumps(body).encode() if body is not None else None,
            headers={"Content-Type": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                return r.status, json.loads(r.read())
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read())

    def test_packs_route_lists_packs_without_their_files(self):
        saved = server.LOCAL_SAMPLES, server.SAMPLES_DIR
        server.LOCAL_SAMPLES = Path(self.tmp.name, "Samples")
        server.SAMPLES_DIR = Path(self.tmp.name, "Drive")
        (server.DATA / "gear.json").unlink(missing_ok=True)
        try:
            make_files(server.LOCAL_SAMPLES, "Kinds/Box A/Loops/a.wav", "Kinds/Box B/b.wav")
            server.scan_folders([str(server.LOCAL_SAMPLES)])
            status, body = self.call("/api/packs")
            self.assertEqual(status, 200)
            self.assertEqual([(p["label"], p["section"], p["loops"], p["total"]) for p in body["packs"]],
                             [("Box A", "Other", 1, 1), ("Box B", "Other", 0, 1)])
            self.assertNotIn("files", body["packs"][0])
            self.assertEqual(body["sections"][0], "Drums")
            self.assertEqual(self.call("/api/packs/refresh", {})[0], 200)
        finally:
            (server.DATA / "gear.json").unlink(missing_ok=True)
            server.LOCAL_SAMPLES, server.SAMPLES_DIR = saved

    def test_aiff_plays_as_a_wav_copy_only_once_you_agree(self):
        saved = server.LOCAL_SAMPLES, server.SAMPLES_DIR, server.make_wav_copy
        server.LOCAL_SAMPLES = Path(self.tmp.name, "AIFF Samples")
        server.SAMPLES_DIR = Path(self.tmp.name, "Drive")
        (server.DATA / "gear.json").unlink(missing_ok=True)
        made = []

        def fake_copy(path, copy):
            made.append(path)
            copy.parent.mkdir(parents=True, exist_ok=True)
            copy.write_bytes(b"RIFF copy")
            return True

        server.make_wav_copy = fake_copy
        try:
            make_files(server.LOCAL_SAMPLES, "Pack/Apple Loop.aif")
            original = server.LOCAL_SAMPLES / "Pack/Apple Loop.aif"
            original.write_bytes(b"FORM original")
            status, body = self.call("/local/Pack/Apple%20Loop.aif")
            self.assertEqual((status, body["needsCopy"]), (409, True))
            self.assertEqual(made, [])
            self.assertEqual(self.call("/api/gear/change", {"op": "copyAiff"})[0], 200)
            for _ in range(2):  # made once, then played from the copy
                with urllib.request.urlopen(self.base + "/local/Pack/Apple%20Loop.aif", timeout=10) as r:
                    self.assertEqual(r.read(), b"RIFF copy")
            self.assertEqual(len(made), 1)
            self.assertEqual(original.read_bytes(), b"FORM original")
            self.assertTrue(server.wav_copy_path(original).is_relative_to(server.DATA))
        finally:
            (server.DATA / "gear.json").unlink(missing_ok=True)
            server.LOCAL_SAMPLES, server.SAMPLES_DIR, server.make_wav_copy = saved

    def test_update_check_route_asks_only_when_called(self):
        saved = server.fetch_latest_release
        calls = []
        server.fetch_latest_release = lambda: calls.append(1) or {"tag_name": "v99.0.0", "html_url": "", "assets": []}
        try:
            self.assertEqual(calls, [])
            status, body = self.call("/api/update/check", {})
            self.assertEqual((status, body["latest"], body["newer"]), (200, "99.0.0", True))
            self.assertEqual(calls, [1])
        finally:
            server.fetch_latest_release = saved

    def test_version_names_this_copy_of_the_code(self):
        with urllib.request.urlopen(self.base + "/api/version", timeout=5) as r:
            got = json.loads(r.read())
        self.assertEqual(got["build"], server.BUILD)
        self.assertEqual(len(server.BUILD), 12)

    def test_progress_round_trip(self):
        self.assertEqual(self.call("/api/progress"), (200, {}))
        saved = {"current": "first-chord", "completed": {"hear-the-sound": "2026-09-22"}}
        self.assertEqual(self.call("/api/progress", saved)[0], 200)
        self.assertEqual(self.call("/api/progress"), (200, saved))

    def test_rejects_progress_that_is_not_an_object(self):
        self.assertEqual(self.call("/api/progress", [1, 2])[0], 400)

    def test_saves_sketch_and_refuses_escape(self):
        midi = base64.b64encode(b"MThd\x00\x00\x00\x06rest").decode()
        status, body = self.call("/api/sketches", {"name": "../../evil", "data": midi})
        self.assertEqual(status, 200)
        self.assertTrue(body["file"].endswith(" evil.mid"))
        self.assertTrue((server.SKETCHES / body["file"]).is_file())
        self.assertIn(body["file"], self.call("/api/sketches")[1])
        self.assertEqual(self.call("/api/sketches/reveal", {"file": "../server.py"})[0], 404)

    def test_rejects_non_midi_sketch(self):
        data = base64.b64encode(b"not midi").decode()
        self.assertEqual(self.call("/api/sketches", {"name": "x", "data": data})[0], 400)

    def test_without_a_model_takes_are_kept_numbered_and_comparable(self):
        card = {"chords": {"score": 5, "evidence": "5 of 8"}}
        status, body = self.call("/api/takes/score", {"metrics": {"ending": {}}, "scorecard": card, "lesson": "x"})
        self.assertEqual((status, body["take"], body["noModel"]), (503, 1, True))
        self.call("/api/takes/score", {"metrics": {"ending": {}}, "scorecard": {"chords": {"score": 7}}, "lesson": "x"})
        self.call("/api/takes/score", {"metrics": {}, "lesson": "other"})
        takes = self.call("/api/takes?lesson=x")[1]
        self.assertEqual([t["take"] for t in takes], [1, 2])
        self.assertEqual([t["report"]["scorecard"]["chords"]["score"] for t in takes], [5, 7])
        self.assertIsNone(takes[0]["report"]["overall"])
        status, body = self.call("/api/takes/compare", {"lesson": "x", "a": 1, "b": 2})
        self.assertEqual((status, body.get("noModel")), (503, True))
        self.assertEqual(self.call("/api/takes/compare", {"lesson": "x", "a": 1, "b": 9})[0], 404)
        self.assertEqual(self.call("/api/takes/compare", [1, 2])[0], 400)
        self.assertRegex(takes[0]["at"], r"[+-]\d\d:\d\d$")  # carries its UTC offset
        self.assertEqual(self.call("/api/takes/score", {"lesson": "x"})[0], 400)

    def test_ask_explains_when_lm_studio_is_off(self):
        status, body = self.call("/api/ask", {"question": "What is a chord?"})
        self.assertEqual(status, 503)
        self.assertIn("LM Studio", body["error"])

    def test_guitar_sample_route_refuses_other_files(self):
        self.assertEqual(self.call("/samples/guitar/..%2F..%2Fserver.py")[0], 404)
        self.assertEqual(self.call("/samples/nope/C3.wav")[0], 404)

    def test_refuses_requests_from_other_sites(self):
        req = urllib.request.Request(
            self.base + "/api/coach", data=b'{"provider": "other", "baseUrl": "https://evil.example"}',
            headers={"Content-Type": "application/json", "Origin": "https://evil.example"},
        )
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(req, timeout=5)
        self.assertEqual(caught.exception.code, 403)
        self.assertEqual(self.call("/api/coach")[1]["baseUrl"], server.lmstudio_address())

    def test_find_local_ai_route_is_guarded_like_the_others(self):
        saved = server.find_local_ai
        server.find_local_ai = lambda: [{"name": "Bionic", "baseUrl": "http://localhost:1235/v1", "models": ["m"]}]
        try:
            self.assertEqual(self.call("/api/coach/local")[1][0]["name"], "Bionic")
            for headers in ({"Origin": "https://evil.example"}, {"Host": "evil.example"}):
                with self.assertRaises(urllib.error.HTTPError) as caught:
                    urllib.request.urlopen(urllib.request.Request(self.base + "/api/coach/local", headers=headers), timeout=5)
                self.assertEqual(caught.exception.code, 403)
        finally:
            server.find_local_ai = saved

    def test_gear_changes_one_at_a_time(self):
        self.assertEqual(self.call("/api/gear/change", {"op": "add", "name": "Akai MPK Mini", "tag": "keyboard"})[0], 200)
        self.call("/api/gear/change", {"op": "add", "name": "Shure SM58", "tag": "microphone"})
        self.call("/api/gear/change", {"op": "hide", "name": "Hype"})
        gear = self.call("/api/gear")[1]
        self.assertEqual([a["name"] for a in gear["added"]], ["Akai MPK Mini", "Shure SM58"])
        self.assertEqual(gear["hidden"], ["Hype"])
        self.call("/api/gear/change", {"op": "remove", "name": "Akai MPK Mini"})
        self.call("/api/gear/change", {"op": "unhide", "name": "Hype"})
        gear = self.call("/api/gear")[1]
        self.assertEqual([a["name"] for a in gear["added"]], ["Shure SM58"])
        self.assertEqual(gear["hidden"], [])
        # A folder that doesn't exist can't be slipped in.
        before = gear["folders"]
        self.assertEqual(len(self.call("/api/gear/change", {"op": "addFolder", "path": "/nonexistent/x"})[1]["folders"]), len(before))
        self.assertEqual(self.call("/api/gear/change", {"op": "wipe"})[0], 400)

    def test_refuses_another_host_name(self):
        req = urllib.request.Request(self.base + "/api/progress", headers={"Host": "evil.example"})
        with self.assertRaises(urllib.error.HTTPError) as caught:
            urllib.request.urlopen(req, timeout=5)
        self.assertEqual(caught.exception.code, 403)

    def test_serves_the_app(self):
        with urllib.request.urlopen(self.base + "/", timeout=5) as r:
            self.assertIn(b"Music Coach", r.read())



class DescribePluginsTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.saved = (server.DATA, server.complete)
        server.DATA = Path(self.tmp.name)
        self.sent = []

    def tearDown(self):
        server.DATA, server.complete = self.saved
        self.tmp.cleanup()

    def fake(self, reply):
        def complete(system, user, max_tokens, temperature, schema=None, timeout=120):
            self.sent.append(user)
            return {"content": json.dumps(reply)}, "m"
        server.complete = complete

    PLUGINS = [
        {"name": "Hypnus", "maker": "Acme", "kind": "instrument"},
        {"name": "Glue", "maker": "Acme", "kind": "effect"},
        {"name": "Secret", "maker": "Acme", "kind": "effect"},
    ]

    def test_sends_only_asked_plugins_once_and_keeps_only_known_labels(self):
        self.fake({"items": [
            {"id": 1, "family": "Synthesizers", "description": "A synth for pads and drones, " + "very " * 20, "good_for": ["synth", "keyboard"]},
            {"id": 2, "family": "Keys and pianos", "description": "Wrong kind.", "good_for": ["reverb"]},
            {"id": 9, "family": "Reverbs", "description": "Not asked.", "good_for": []},
        ]})
        status, body = server.describe_plugins(["Hypnus", "Glue", "Not installed"], self.PLUGINS)
        self.assertEqual(status, 200)
        self.assertEqual(body["status"], "done")
        self.assertEqual(len(self.sent), 1)
        self.assertIn("Hypnus", self.sent[0])
        self.assertNotIn("Secret", self.sent[0])  # not asked for
        hyp = body["labels"]["Acme|Hypnus"]
        self.assertEqual(hyp["family"], "Synthesizers")
        self.assertLessEqual(len(hyp["description"].split()), 12)
        self.assertEqual(hyp["good_for"], ["synth"])  # "keyboard" is not a plugin tag
        # An instrument family for an effect is dropped, with its words and tags.
        self.assertEqual(body["labels"]["Acme|Glue"], {"family": "", "description": "", "good_for": []})
        # Saved: asking again sends nothing.
        server.describe_plugins(["Hypnus", "Glue"], self.PLUGINS)
        self.assertEqual(len(self.sent), 1)
        self.assertEqual(server.load_labels()["Acme|Hypnus"]["family"], "Synthesizers")

    def test_skipped_and_string_ids_are_saved_so_nothing_is_sent_twice(self):
        self.fake({"items": [{"id": "1", "family": "Synthesizers", "description": "Pads.", "good_for": ["synth", "reverb"]}]})
        _, body = server.describe_plugins(["Hypnus", "Glue"], self.PLUGINS)
        self.assertEqual(body["labels"]["Acme|Hypnus"]["good_for"], ["synth"])  # an instrument can't be your reverb
        self.assertEqual(body["labels"]["Acme|Glue"]["family"], "")  # skipped by the model: saved blank
        server.describe_plugins(["Hypnus", "Glue"], self.PLUGINS)
        self.assertEqual(len(self.sent), 1)

    def test_a_failed_batch_keeps_the_ones_before_it(self):
        plugins = [{"name": f"P{i}", "maker": "Acme", "kind": "effect"} for i in range(server.DESCRIBE_BATCH + 1)]
        calls = []

        def complete(system, user, *args, **kwargs):
            calls.append(user)
            if len(calls) == 2:
                raise server.CoachError("Down.")
            return {"content": json.dumps({"items": []})}, "m"

        server.complete = complete
        status, body = server.describe_plugins([p["name"] for p in plugins], plugins)
        self.assertEqual((status, body["status"]), (200, "error"))
        self.assertEqual(len(server.load_labels()), server.DESCRIBE_BATCH)

    def test_one_sort_at_a_time(self):
        self.fake({"items": []})
        with server.DESCRIBE_LOCK:
            status, _ = server.describe_plugins(["Hypnus"], self.PLUGINS)
        self.assertEqual(status, 409)
        self.assertEqual(self.sent, [])

    def test_without_a_model_nothing_is_saved(self):
        def off(*args, **kwargs):
            raise server.CoachOff("Add a key.")
        server.complete = off
        status, body = server.describe_plugins(["Hypnus"], self.PLUGINS)
        self.assertEqual((status, body["status"]), (200, "off"))
        self.assertEqual(server.load_labels(), {})



class PlacesTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.saved = (server.DATA, server.SKETCHES, Path.home)
        server.DATA, server.SKETCHES = root / "data", root / "Music Coach Sketches"
        (root / "home" / ".Trash").mkdir(parents=True)
        Path.home = staticmethod(lambda: root / "home")
        self.root = root

    def tearDown(self):
        server.DATA, server.SKETCHES, Path.home = self.saved
        server.UNINSTALLED.clear()
        self.tmp.cleanup()

    def test_knows_when_it_runs_inside_the_app(self):
        self.assertEqual(server.app_bundle(Path("/Applications/Music Coach.app/Contents/Resources/app")), Path("/Applications/Music Coach.app"))
        self.assertIsNone(server.app_bundle(Path("/Users/me/music-coach")))

    def test_uninstall_moves_to_the_trash_and_keeps_data_unless_asked(self):
        app = self.root / "Music Coach.app"
        app.mkdir()
        server.DATA.mkdir()
        (server.DATA / "progress.json").write_text("{}")
        status, body = server.uninstall(False, bundle=app)
        self.assertEqual(status, 200)
        self.assertFalse(app.exists())
        self.assertTrue((Path.home() / ".Trash" / "Music Coach.app").exists())
        self.assertTrue((server.DATA / "progress.json").exists())

    def test_uninstall_with_data_never_moves_a_folder_you_chose(self):
        app = self.root / "Music Coach.app"
        app.mkdir()
        mine = self.root / "My songs"
        mine.mkdir()
        (mine / "keep.txt").write_text("not a sketch")
        server.write_json(server.DATA / "gear.json", server.clean_prefs({"sketchesDir": str(mine)}))
        status, body = server.uninstall(True, bundle=app)
        self.assertEqual(status, 200)
        self.assertFalse(server.DATA.exists())
        self.assertTrue((mine / "keep.txt").exists())
        self.assertEqual(body["kept"], [str(mine)])

    def test_running_from_code_says_how_to_remove_it(self):
        status, body = server.uninstall(True)  # the tests run from the code folder
        self.assertEqual(status, 400)
        self.assertIn("code folder", body["error"])

    def test_moving_sketches_never_overwrites(self):
        src, dest = self.root / "a", self.root / "b"
        src.mkdir()
        dest.mkdir()
        one, two = "2026-09-23-1405 one.mid", "2026-09-23-1406 two.mid"
        (src / one).write_bytes(b"MThd1")
        (src / two).write_bytes(b"MThd2")
        (src / "my own song.mid").write_bytes(b"MThd3")  # not made by the app: never moved
        (dest / two).write_bytes(b"MThdX")
        self.assertEqual(server.move_sketches(src, dest), (1, 1))
        self.assertEqual((dest / two).read_bytes(), b"MThdX")
        self.assertTrue((src / two).exists())
        self.assertTrue((src / "my own song.mid").exists())

    def test_refuses_a_copy_running_from_a_disk_image(self):
        status, body = server.uninstall(True, bundle=Path("/Volumes/Music Coach/Music Coach.app"))
        self.assertEqual(status, 400)
        self.assertFalse(server.UNINSTALLED.is_set())

    def test_a_chosen_folder_that_holds_the_data_keeps_both(self):
        app = self.root / "Music Coach.app"
        app.mkdir()
        server.DATA.mkdir()
        server.write_json(server.DATA / "gear.json", server.clean_prefs({"sketchesDir": str(server.DATA / "sk")}))
        status, body = server.uninstall(True, bundle=app)
        self.assertEqual(status, 200)
        self.assertTrue(server.DATA.exists())
        self.assertIn(str(server.DATA), body["kept"])

    def test_trash_names_never_collide(self):
        for _ in range(3):
            f = self.root / "Music Coach.app"
            f.mkdir()
            server.to_trash(f)
        self.assertEqual(sorted(p.name for p in (Path.home() / ".Trash").iterdir()),
                         ["Music Coach 2.app", "Music Coach 3.app", "Music Coach.app"])

    def test_sketches_folder_is_the_default_until_you_choose(self):
        self.assertEqual(server.sketches_dir(), server.SKETCHES)
        server.write_json(server.DATA / "gear.json", server.clean_prefs({"sketchesDir": "/tmp/x"}))
        self.assertEqual(server.sketches_dir(), Path("/tmp/x"))
        self.assertEqual(server.clean_prefs({"sketchesDir": "relative"})["sketchesDir"], "")


if __name__ == "__main__":
    unittest.main()
