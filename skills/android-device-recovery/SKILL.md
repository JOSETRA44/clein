---
name: android-device-recovery
description: Operate the local androidctl CLI/MCP (repo clein) to diagnose, manage and rescue Android phones over adb on Windows, Linux or macOS. Use when the user asks about a phone or tablet — "my phone is not detected", "adb unauthorized", "storage full", "back up my photos", "broken screen", "which apps spy on me", logcat, apps, files, shell or Wi-Fi debugging — also in Spanish ("el móvil no aparece", "almacenamiento lleno", "pantalla rota", "copia de seguridad").
metadata:
  short-description: Intent router and safety contract for androidctl
---

# androidctl: route by intent, under a verifiable contract

Every name in backticks is an MCP tool (snake_case) or a CLI command (`androidctl …`) that exists in this repo; `test/skill-contract.test.ts` fails if one does not.

## Start here

- Something failed, or this is the first call: run `doctor` (CLI `androidctl doctor`). Apply its `Fix:` lines in order, critical first, and run it again. `ready: false` (exit code 1) means no phone can be worked with yet.
- Then `device_list` (CLI `androidctl devices`) and pick tools only from the device's `capabilities`. With one phone connected the device id may be omitted; with several, pass `--device <id>`.

## Route by intent

| The user wants… | Use, in this order |
|---|---|
| to know why the phone is not detected or "unauthorized" | `doctor`, then follow its Fix; `device_list` |
| a health check or a report | `health_report` (CLI `androidctl report [file.html]`), `device_diagnose` |
| to free storage | `storage_analyze`, `storage_largest`; MCP prompt `storage_cleanup` |
| to back up or rescue data | `backup_start`, `backup_verify`, `backup_export` (rules 5–6) |
| to use a phone with a broken screen | `screen_status`, `screen_wake`, `ui_dump`, `ui_tap` / `input_key`, `mirror`; MCP prompt `broken_screen_rescue` |
| a security or privacy review | `perms_audit`, `perms_show`, `net_status`; MCP prompt `security_audit` |
| to debug an app | `logs_read`, `ps`, `app_info`, `apps_list`, `ports_reverse` |
| network problems | `net_status`, `net_ping` |
| Wi-Fi debugging | `wireless_pair` then `wireless_connect` (Android 11+), or `wireless_enable` from USB |
| to run something on the phone | `shell_exec` (rule 2) |
| to see what was changed | `audit_log` (CLI `androidctl audit`) |

## Contract

1. **Diagnose before guessing.** On `EXTERNAL_TOOL`, `DEVICE_UNAVAILABLE` or a phone missing from `device_list`, run `doctor` and act on its Fix lines; never retry the same call blindly.
2. **Nothing changes the phone without confirmation.** Operations that change the phone refuse to run without `--yes` (CLI) or `confirm: true` (MCP): ask the user for that exact action first, and confirm only what they approved. `shell_exec` runs read-only commands directly and needs confirmation for anything else.
3. **Refusals are final.** Commands `shell_exec` refuses (wipe, format, `rm -r` of the root) are refused even with confirmation; do not rephrase or split them to get past the check.
4. **Read-only mode is respected.** With `ANDROIDCTL_POLICY=read-only` (or `androidctl-mcp --read-only`) every write is refused and MCP does not offer write tools; do not look for another way.
5. **Secrets stay out of the conversation.** The backup passphrase goes in `ANDROIDCTL_BACKUP_SECRET` (at least 12 characters), never in `--secret`, prompts, logs or files. Text typed with `input_text` is redacted from the audit log; still, never type unlock PINs, patterns or passwords for the user.
6. **A backup counts only after it verifies.** Run `backup_verify` before reporting success, and report `complete: false` and its `warnings` as a partial rescue. `backup_export` refuses to overwrite a file. `/sdcard` is archived under `0/…` (the real folder behind the link).
7. **Locked and unauthorized phones are the owner's.** An `unauthorized` phone cannot be authorized without its screen, and a secure lock is unlocked only by its owner (for example through `mirror`); do not suggest ways around either.
8. **Act on the error code.** Errors carry `error.code`: `VALIDATION` (fix the input), `NOT_FOUND`, `DEVICE_UNAVAILABLE` (rule 1), `INTEGRITY` (the backup is damaged: do not export it), `INVALID_STATE` (a backup job is not in a state that allows it: check `backup_status`), `EXTERNAL_TOOL` (rule 1), `CONFIRMATION_REQUIRED` (rule 2), `POLICY_DENIED` (rule 4).

## What androidctl does not do

- No MTP access: it works over adb (and lists fastboot devices). Without USB debugging only the owner's own tools apply.
- No flashing, erasing or unlocking of bootloaders: `reboot` can enter `bootloader`, `recovery` or `sideload`, nothing more.
- No private app data without root: backups cover what adb can read, by default `/sdcard`.
