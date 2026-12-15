#!/usr/bin/env python3
"""
Reclone tool: deletes the current project folder and clones it again from its
own Git remote. Auto-detects the project root and origin URL from the current
directory. All information can be overridden interactively at runtime.
Includes a 3-round randomized confirmation to prevent accidental deletion.
"""

import os
import random
import shutil
import subprocess
import sys


def ask(prompt: str) -> str:
    try:
        return input(prompt).strip()
    except (EOFError, KeyboardInterrupt):
        print("\nAborted.")
        sys.exit(1)


def confirm_once() -> bool:
    yes_value = random.choice([0, 1])
    no_value = 1 - yes_value

    print("\nThis will PERMANENTLY DELETE the project folder and re-clone it.")
    answer = ask(f"delete?[{yes_value}=yes, {no_value}=no] > ")

    if answer == str(yes_value):
        return True
    if answer == str(no_value):
        print("You chose 'no'.")
        return False

    print(f"Unrecognized input ('{answer}'), treated as 'no'.")
    return False


def git(args, cwd=None):
    return subprocess.run(
        ["git", *args],
        cwd=cwd,
        capture_output=True,
        text=True,
    )


def detect_project() -> tuple[str | None, str | None]:
    """Return (project_root, origin_url) from the current directory, or None."""
    root_res = git(["rev-parse", "--show-toplevel"])
    if root_res.returncode != 0:
        return None, None
    root = root_res.stdout.strip()

    url_res = git(["remote", "get-url", "origin"], cwd=root)
    url = url_res.stdout.strip() if url_res.returncode == 0 else None
    return root, url


def main() -> None:
    print("=== Git Project Reclone ===\n")

    if shutil.which("git") is None:
        print("Error: 'git' was not found on PATH. Please install Git first.")
        sys.exit(1)

    detected_root, detected_url = detect_project()

    if detected_root:
        print(f"Detected project root: {detected_root}")
        if detected_url:
            print(f"Detected origin URL:   {detected_url}")
        else:
            print("No 'origin' remote found in this repository.")
    else:
        print("Not inside a Git repository (no project root detected).")

    # --- Repo URL ---
    if detected_url:
        ans = ask(f"\nUse detected URL? [{detected_url}] (Enter = yes, or type a new URL): ")
        repo_url = ans or detected_url
    else:
        repo_url = ask("\nRemote repository URL (e.g. https://github.com/user/repo.git): ")
    if not repo_url:
        print("Error: repository URL is required.")
        sys.exit(1)

    # --- Target folder ---
    if detected_root:
        ans = ask(f"Use detected project folder? [{detected_root}] (Enter = yes, or type a new path): ")
        target_dir = ans or detected_root
    else:
        target_dir = ask("Local project folder to delete and re-clone into: ")
    if not target_dir:
        print("Error: target folder is required.")
        sys.exit(1)

    target_dir = os.path.abspath(os.path.expanduser(target_dir))
    parent_dir = os.path.dirname(target_dir)

    exists = os.path.exists(target_dir)
    if exists:
        if not os.path.isdir(target_dir):
            print(f"Error: '{target_dir}' exists but is not a directory.")
            sys.exit(1)
        print(f"\nTarget folder: {target_dir}")
        print("Contents will be PERMANENTLY DELETED.")
    else:
        print(f"\nTarget folder does not exist yet: {target_dir}")
        print("Nothing to delete; it will just be cloned.")

    for _ in range(3):
        if not confirm_once():
            print("\nCancelled. No changes were made.")
            sys.exit(0)

    if exists:
        print(f"\nDeleting '{target_dir}' ...")
        try:
            shutil.rmtree(target_dir)
        except Exception as e:
            print(f"Error while deleting: {e}")
            sys.exit(1)
        print("Deleted.")

    os.makedirs(parent_dir, exist_ok=True)

    print(f"\nCloning '{repo_url}' into '{target_dir}' ...")
    result = subprocess.run(["git", "clone", repo_url, target_dir], cwd=parent_dir)
    if result.returncode != 0:
        print("Error: git clone failed.")
        sys.exit(result.returncode)

    print("\nDone. Project re-cloned successfully.")


if __name__ == "__main__":
    main()