#!/usr/bin/env python3
"""
Adapted Elemental Quartet Pipeline Runner for ChGK Show-Control (`chgk_cascade_runner.py`).
Powered by `elemental-quartet` (/data/data/com.termux/files/home/storage/prog/experiments/elemental-quartet)
with built-in Termux/Android OOM, Go/Scudo GC, MemGuard, and Connect-RPC in-process subagent transport.

Adaptations over stock `code` preset:
  1. `ChgkWorktreeAdapter`: Enforces ES-Module syntax check (`node --check` on every `.js`/`.mjs`)
     before running `node --test` inside the deterministic gate.
  2. `pipeline` subcommand: Orchestrates multi-wave full-stack builds back-to-back, auto-packing
     merged files from earlier waves into context for downstream waves and persisting live progress
     to `.quartet_pipeline_status.json`.
"""

import argparse
import json
import os
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path
from typing import List, Sequence, Tuple

sys.path.insert(0, "/data/data/com.termux/files/home/storage/prog/experiments/elemental-quartet")

from elemental_quartet import CascadeEngine, CascadeRunConfig, MemoryProfile, QuartetRouterConfig  # noqa: E402
from elemental_quartet.presets.code_worktree import CodeWorktreeAdapter  # noqa: E402

PROJECT_ROOT = Path(__file__).resolve().parent
STATUS_FILE = PROJECT_ROOT / ".quartet_pipeline_status.json"

DOMAIN_TITLE = "Broadcast Audio/Video Show-Control Engineering («Что? Где? Когда?»)"
DOMAIN_INVARIANTS = """1. **Zero External NPM Dependencies**: Use ONLY Node.js >=18 built-in modules (`node:http`, `node:fs`, `node:path`, `node:url`, `node:test`, `node:assert`) on the backend and native modern Browser ES Modules (`Web Audio API`, `HTMLMediaElement`, `HTMLCanvasElement`, `BroadcastChannel`, `EventSource`) on the frontend. Never run `npm install`.
2. **Click-Free Audio & Glitch-Free Video Transitions**:
   - Clicking an idle cue starts its audio immediately at full gain (0 ms fade-in from silence) & crossfades ceiling video from `idle` to the cue's visual effect.
   - Clicking the SAME active cue button a second time performs a perceptually uniform fade-out that cuts into a stereo Echo-Dust reverb tail at `echoCutMs`, and crossfades ceiling video back to the continuous looped `idle` video.
   - Clicking a DIFFERENT cue button while one is active performs a simultaneous audio crossfade (outgoing track fades out cleanly along a perceptual loudness curve with NO echo-dust tail, while incoming track fades in smoothly with a <=550 ms cap; if outgoing audio had already ended, incoming starts immediately at 1.0 with 0 ms fade-in) and crossfades ceiling video to the new cue's effect.
   - Natural track completion resets the active button and crossfades ceiling video back to looped `idle`, EXCEPT for cues with `holdVideoOnEnd: true` (`tea_pause`, `music_pause`, `award_fanfare`, `credits_macabre`), where ceiling video remains active and loops continuously until dismissed; cues with `visualOnly: true` (`credits_macabre`) intentionally play zero audio (neither MP3 nor synth) while crossfading out any previously playing audio and looping their ceiling visual infinitely.
3. **Live Playable Fallbacks + Drop-In Real Media Auto-Discovery**: Every cue must work immediately out of the box via Web Audio synthesis (including exact 50s/60s and 15s/20s timer beeps) and 60fps Canvas ceiling visuals when `media/audio/` or `media/video/` files are not yet placed on disk, while automatically switching to real media files served with HTTP 206 `Range` support as soon as files are dropped into `media/audio/` or `media/video/`.
4. **100% Spec Fidelity & Zero Gate-Gaming**: Implement every module completely with zero TODO placeholders, zero skipped tests, and clean `node --check` + `node --test` verification."""

DEFAULT_GATE_CMD = "node --test"
COPY_ARTIFACTS: List[str] = []


class ChgkWorktreeAdapter(CodeWorktreeAdapter):
    """Extends CodeWorktreeAdapter with automatic recursive ES-module syntax validation."""

    def run_deterministic_gate(self, cfg: CascadeRunConfig, work_dir: Path) -> Tuple[bool, str]:
        syntax_errors: List[str] = []
        for root, dirs, files in os.walk(work_dir):
            if ".git" in dirs:
                dirs.remove(".git")
            if "node_modules" in dirs:
                dirs.remove("node_modules")
            for fn in sorted(files):
                if fn.endswith((".js", ".mjs")):
                    fp = Path(root) / fn
                    rel = fp.relative_to(work_dir)
                    chk = subprocess.run(
                        ["node", "--check", str(fp)],
                        cwd=str(work_dir),
                        text=True,
                        capture_output=True,
                    )
                    if chk.returncode != 0:
                        err = ((chk.stdout or "") + "\n" + (chk.stderr or "")).strip()
                        syntax_errors.append(f"- Syntax error in `{rel}`:\n{err}")

        base_ok, base_out = super().run_deterministic_gate(cfg, work_dir)
        if syntax_errors:
            combined = "\n".join(syntax_errors) + ("\n" + base_out if base_out else "")
            return False, combined
        return base_ok, base_out


def _discover_repo_context_files(root: Path) -> List[str]:
    candidates: List[str] = []
    for rel in (
        "package.json",
        "public/js/catalog.js",
        "public/js/transition-controller.js",
        "server.mjs",
    ):
        fp = root / rel
        if fp.is_file():
            candidates.append(f"{rel}:1-400")
    return candidates


def _write_pipeline_status(payload: dict) -> None:
    tmp = PROJECT_ROOT / f".quartet_pipeline_status.{os.getpid()}.tmp"
    payload["updated_at"] = datetime.now().isoformat(timespec="seconds")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(STATUS_FILE)


def _run_single_stage(
    branch: str,
    brief_file: Path,
    gate_cmd: str,
    context_files: Sequence[str],
    reference_files: Sequence[str],
    args: argparse.Namespace,
    no_merge: bool = False,
) -> Tuple[bool, str]:
    adapter = ChgkWorktreeAdapter(
        repo_root=PROJECT_ROOT,
        branch=branch,
        gate_cmd=gate_cmd,
        domain_title=DOMAIN_TITLE,
        domain_invariants=DOMAIN_INVARIANTS,
        context_files=context_files,
        reference_files=reference_files,
        copy_artifacts=COPY_ARTIFACTS,
        auto_merge=not no_merge,
    )
    cfg = CascadeRunConfig(
        task_id=branch,
        brief_text=brief_file.resolve().read_text(encoding="utf-8"),
        router=QuartetRouterConfig(
            light_batch=args.light_batch,
            heavy_core=args.heavy_core,
            carbon_core=args.carbon_core,
            stage_checkpoint=args.stage_checkpoint,
            apex_review=args.apex_review,
        ),
        memory_profile=MemoryProfile.from_preset(args.mem_profile),
        resume=args.resume,
        max_rounds=args.max_rounds,
    )
    outcome = CascadeEngine().run(adapter, cfg)
    return outcome.approved, str(outcome.final_artifact or "")


def _add_model_flags(p: argparse.ArgumentParser) -> None:
    p.add_argument("--gate-cmd", default=DEFAULT_GATE_CMD)
    p.add_argument("--light-batch", action="store_true")
    p.add_argument("--heavy-core", action="store_true")
    p.add_argument("--carbon-core", action="store_true")
    p.add_argument("--stage-checkpoint", action="store_true")
    p.add_argument("--apex-review", action="store_true")
    p.add_argument("--resume", action="store_true")
    p.add_argument("--max-rounds", type=int, default=3)
    p.add_argument(
        "--mem-profile",
        default="mobile-balanced",
        choices=["auto", "mobile-strict", "mobile-balanced", "desktop"],
    )


def main() -> None:
    ap = argparse.ArgumentParser(description="ChGK Show-Control Elemental Quartet Runner")
    sub = ap.add_subparsers(dest="cmd", required=True)

    pr = sub.add_parser("run", help="Run a single git-worktree Quartet stage")
    pr.add_argument("--branch", required=True)
    pr.add_argument("--brief-file", required=True)
    pr.add_argument("--context-files", action="append", default=[])
    pr.add_argument("--reference-files", action="append", default=[])
    pr.add_argument("--no-merge", action="store_true")
    _add_model_flags(pr)

    pp = sub.add_parser("pipeline", help="Run an ordered multi-wave Quartet build pipeline")
    pp.add_argument(
        "--stage",
        action="append",
        required=True,
        help="Stage spec in form `branch_name:path/to/brief.md` (repeatable in execution order)",
    )
    _add_model_flags(pp)

    args = ap.parse_args()

    if args.cmd == "run":
        ok, sha = _run_single_stage(
            branch=args.branch,
            brief_file=Path(args.brief_file),
            gate_cmd=args.gate_cmd,
            context_files=args.context_files,
            reference_files=args.reference_files,
            args=args,
            no_merge=args.no_merge,
        )
        if not ok:
            sys.exit(2)
        print(f"=== Stage `{args.branch}` APPROVED & merged ({sha}) ===")
        return

    if args.cmd == "pipeline":
        stages: List[Tuple[str, Path]] = []
        for raw in args.stage:
            if ":" not in raw:
                raise SystemExit(f"Invalid --stage `{raw}` (expected `branch:brief_path`)")
            b_name, b_path = raw.split(":", 1)
            stages.append((b_name.strip(), (PROJECT_ROOT / b_path.strip()).resolve()))

        status = {
            "pipeline_started_at": datetime.now().isoformat(timespec="seconds"),
            "state": "RUNNING",
            "current_stage": None,
            "stages": [
                {"branch": b, "brief": str(p.relative_to(PROJECT_ROOT)), "status": "PENDING", "merged_sha": None}
                for b, p in stages
            ],
        }
        _write_pipeline_status(status)

        for idx, (branch, brief_path) in enumerate(stages):
            t0 = time.monotonic()
            status["current_stage"] = branch
            status["stages"][idx]["status"] = "IN_PROGRESS"
            _write_pipeline_status(status)

            ctx_files = _discover_repo_context_files(PROJECT_ROOT)
            print(f"\n>>> [ChGK Quartet Pipeline] Wave {idx + 1}/{len(stages)}: `{branch}` (ctx={ctx_files}) <<<", flush=True)
            ok, sha = _run_single_stage(
                branch=branch,
                brief_file=brief_path,
                gate_cmd=args.gate_cmd,
                context_files=ctx_files,
                reference_files=[],
                args=args,
                no_merge=False,
            )
            dur_s = round(time.monotonic() - t0, 1)
            if not ok:
                status["state"] = "FAILED"
                status["stages"][idx]["status"] = "FAILED"
                status["stages"][idx]["duration_s"] = dur_s
                _write_pipeline_status(status)
                sys.exit(2)

            status["stages"][idx]["status"] = "APPROVED_MERGED"
            status["stages"][idx]["merged_sha"] = sha
            status["stages"][idx]["duration_s"] = dur_s
            _write_pipeline_status(status)

        status["state"] = "COMPLETED"
        status["current_stage"] = None
        _write_pipeline_status(status)
        print("\n=== ALL CHGK QUARTET PIPELINE WAVES APPROVED & MERGED ===", flush=True)


if __name__ == "__main__":
    main()
