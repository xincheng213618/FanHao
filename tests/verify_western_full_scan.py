import sys
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools"))

from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import full_scan_core_library as scanner


with TemporaryDirectory(prefix="fanhao-western-full-scan-") as temp_dir:
    western_root = Path(temp_dir) / "R"
    person_dir = western_root / "Anjelica"
    collection_dir = person_dir / "Collection"
    collection_dir.mkdir(parents=True)
    (collection_dir / "alpha.mp4").write_bytes(b"video-a")
    (collection_dir / "alpha.jpg").write_bytes(b"image-a")
    (collection_dir / "beta.wmv").write_bytes(b"video-b")
    (collection_dir / "folder.jpg").write_bytes(b"shared-image")

    original_roots = scanner.WESTERN_ROOTS
    scanner.WESTERN_ROOTS = [western_root]
    try:
        works = scanner.scan_person(person_dir, [western_root])
    finally:
        scanner.WESTERN_ROOTS = original_roots

    assert len(works) == 2, "Western full scan must create one work per video"
    assert [work.title for work in works] == ["alpha.mp4", "beta.wmv"]
    assert all(len(work.videos) == 1 for work in works)
    assert all(work.work_dir.suffix.lower() in scanner.VIDEO_EXTS for work in works)
    assert len(works[0].images) == 1, "Same-basename image should stay with its video"
    assert len(works[1].images) == 0, "Shared folder image must not leak across multiple videos"

    flat_dir, single_dir = person_dir / "Flat", person_dir / "Only"
    names = [f"FLAT-{1000 + index}" for index in range(160)]
    entries = [flat_dir / name for stem in names for name in (
        f"{stem}.mp4", f"{stem.lower()}.jpg", f"{stem}.nfo", f"{stem}.zh-CN.srt"
    )]
    entries.extend([flat_dir / "unowned.jpg", single_dir / "one.mp4", single_dir / "other.jpg"])
    with patch.object(scanner, "walk_files", return_value=entries), patch.object(scanner, "file_base", wraps=scanner.file_base) as stem_reads:
        flat_works = scanner.scan_single_video_person(person_dir, [western_root])
        assert stem_reads.call_count <= len(entries) * 2, "full scan must classify a sidecar stem once per directory"
    assert [work.title for work in flat_works] == [*(f"{stem}.mp4" for stem in names), "one.mp4"]
    for work, stem in zip(flat_works, names):
        assert [image.name for image in work.images] == [f"{stem.lower()}.jpg"]
        assert [info.name for info in work.infos] == [f"{stem}.nfo"]
    assert [image.name for image in flat_works[-1].images] == ["other.jpg"], "an only video still owns its directory's shared artwork"

print("Western full scan verification passed.")
