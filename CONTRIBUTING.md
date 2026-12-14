# Contributing

Keep the skill focused on interactive GLB particle calibration and model-to-particle transitions. Decorative background particles and one-off shader experiments belong elsewhere.

Before opening a change:

1. Run the skill validator:

   ```bash
   python3 "$HOME/.codex/skills/.system/skill-creator/scripts/quick_validate.py" .
   ```

2. Run the checks for the host app that consumes the reference files.
3. Update `CHANGELOG.md` when the public skill contract changes.
4. Keep product-specific data, routes, and credentials out of the reference assets.
