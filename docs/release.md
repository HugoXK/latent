# Release process

- Status: implemented (`v0.3`)
- Date: 2026-11-27
- Owner: HugoXK

Releases are **manual and two-phase**. Never release from a red `main`, and never
push the release commit directly to `main`; the release PR goes through the same
`ci-ok`, `pr-lint` and `review-gate` gates as any other change.

## 1. Prepare

```sh
gh workflow run release.yml -f mode=prepare -f version=0.3.0
```

The workflow:

1. reads the latest `ci` run on `main` and refuses unless it is `success`;
2. checks out that exact green commit;
3. runs `pnpm check` and the Python script tests;
4. runs `.github/scripts/release.py --version 0.3.0 --write`, which:
   - folds `changelog.d/*.md` into a `## [0.3.0] - YYYY-MM-DD` section in
     `CHANGELOG.md`;
   - bumps the root, `packages/*` and `apps/*` `package.json` versions;
   - deletes the consumed fragments and leaves `changelog.d/README.md`;
5. commits on `release/v0.3.0` and pushes the branch. It opens a release PR **only** when a `RELEASE_PR_TOKEN` secret exists; with the default `GITHUB_TOKEN` the pull request would not trigger `ci`/`pr-lint`/`review-gate`, so instead it prints the compare URL and a human opens the PR. Either path ends in a normal, fully checked release PR.

The release PR is mechanical: it contains the changelog and version changes only.
It is reviewed and merged like any other PR, with the same required checks — which is why the no-token path exists.

Publishing is atomic: the release is created as a **draft**, its assets are
uploaded, provenance is attested, and only then is the draft published. A failed
or cancelled `verify` never reaches `publish`, and a failed attestation leaves
nothing public.

A version containing a hyphen (`0.2.0-alpha.1`, `1.0.0-rc.2`) is a **prerelease**:
it publishes with `--prerelease --latest=false` and is never the repository's
"Latest" release. A final version (`1.0.0`) publishes with `--latest`. The rule
lives once, in `release.py --release-flags`, and both the `gh release create` and
the `gh release edit --draft=false` call consume that single output.

## 2. Publish

After the release PR is merged and `main` is green again:

```sh
gh workflow run release.yml -f mode=publish -f version=0.3.0
```

The workflow refuses unless the version is a semantic version, `main` is green,
no changelog fragments remain, and `package.json` already carries the version. The
version is checked in `verify`, before anything exists to sign: `0.3`, `v0.3.0`, an
empty input or a suffix on a short version is refused with `VERSION-INVALID`, so a
typo cannot leave a `v<version>` tag that no release points at. A hyphenated
version is a prerelease and stays valid. It then:

1. prints the release notes from `CHANGELOG.md` (`release.py --notes`);
2. builds `sbom.json` with `.github/scripts/sbom.py` from
   `pnpm list --json --depth Infinity`;
3. creates a source archive `latent-0.3.0.tar.gz` from the verified main commit;
4. attaches the GitHub release to the tag `sign-tag` already created and verified —
   it does not create the tag itself;
5. refuses to continue if `sbom.py --verify` rejects `sbom.json` — every
   component must carry the canonical npm purl, a hash from `pnpm-lock.yaml` and a
   license from the installed `node_modules` (a workspace package carries
   `latent:source=workspace` instead of a registry hash), so the document that
   names the dependencies is checked before it is attested;
6. writes `SHA256SUMS` for the archive and the SBOM;
7. uploads `sbom.json`, the source archive, `SHA256SUMS` and
   `release-signing-key.asc`;
8. records a build-provenance attestation for all three published files: the
   source archive, `sbom.json` and `SHA256SUMS`.

The tag points at the commit whose CI run was verified at the start of the job, not
at whatever `main` happens to be later.

### Verify a signed release

The `sign-tag` job imports the release signing identity from
`secrets.RELEASE_GPG_PRIVATE_KEY` / `secrets.RELEASE_GPG_FINGERPRINT`, signs
`v<version>` on the verified commit and pushes the tag **before** `publish`
creates the release, so a published release cannot be re-pointed silently. If the
key material is missing the job refuses; the release is never published unsigned.

Every release publishes two assets next to `sbom.json` and the source archive:

- `release-signing-key.asc` — the armored **public** key;
- `release-signing-key.fingerprint` — the fingerprint that key must have, written by
  the same job from `gpg --fingerprint --with-colons`.

The private key never enters this repository, a branch or a workflow file.

### Verify the artifacts

```sh
gh release download v0.3.0 -R HugoXK/latent \
  --pattern 'latent-0.3.0.tar.gz' --pattern sbom.json --pattern SHA256SUMS
sha256sum -c SHA256SUMS                       # both files match the manifest
gh attestation verify latent-0.3.0.tar.gz -R HugoXK/latent
gh attestation verify sbom.json -R HugoXK/latent
gh attestation verify SHA256SUMS -R HugoXK/latent
python3 .github/scripts/sbom.py --verify sbom.json   # from the same tag
```

`sha256sum -c` proves the download is the file the manifest names; the attestation
proves the file was built by this workflow from this repository; `--verify` proves
the SBOM still satisfies the field rules. None of the three substitutes for
another: a hash alone says nothing about who produced the file, and an attestation
of a document with no hashes says nothing about what is inside it.

A consumer authenticates the key before importing it:

```sh
gh release download v0.3.0 -R HugoXK/latent \
  --pattern release-signing-key.asc \
  --pattern release-signing-key.fingerprint
gpg --import release-signing-key.asc
gpg --fingerprint                    # must equal the content of the .fingerprint asset
git fetch --tags origin
git tag -v v0.3.0                    # Good signature from the release identity
git rev-list -n1 v0.3.0              # the commit the signature covers
```

Compare the fingerprint before you use the key, and keep it: check later releases
against the value you first accepted, because an attacker who can replace the key
asset can replace the fingerprint asset with it. That pinning is what turns the
comparison into authentication rather than trust-on-first-use. The owner therefore
also publishes the fingerprint **out of band** — through the team channel that
announces the release identity, not only inside the release it signs.

**The fingerprint is not provisioned yet.** There is no value in this document and
none is invented: when the owner provisions `RELEASE_GPG_PRIVATE_KEY` and
`RELEASE_GPG_FINGERPRINT`, the release publishes the asset and announces the value
out of band. The provisioning step is tracked on #219 together with the Owner
approval for the release-signing class.

`Good signature` means the tag object was signed by that key over the object it
names, so the tag cannot be re-pointed to another commit without a new signature;
`git rev-list -n1` shows the commit the signature covers. `gpg --fingerprint` must
match the fingerprint published by the named release owner. Until the owner
provisions `RELEASE_GPG_PRIVATE_KEY` and `RELEASE_GPG_FINGERPRINT` there is no key
and no asset, so this section describes the mechanism, not a key that exists today.

`git tag -v` fails on a tag that was re-created without a signature or whose tag
object was edited, which is the case this protects against.

<a id="operator-provisioning"></a>

### Provisioning the signing identity

`RELEASE_GPG_PRIVATE_KEY` and `RELEASE_GPG_FINGERPRINT` are provisioned once, by the
named release owner, in repository settings — never committed to the repository, a
branch or a workflow file. Until both exist, a `mode:publish` run stops at `sign-tag`
with nothing tagged and nothing published, and re-running before provisioning
changes nothing. Forbidden workarounds: `--target`, an unsigned tag, a personal key.

## Tag rotation and deletion

- **Rotation:** publish the new key and keep the retired **public** key published,
  so tags signed with it still verify. `git tag -v` on an old tag must keep
  working; never re-sign an existing tag with a new key to "fix" it.
- **Deletion:** a pushed tag may be deleted only when **no release and no draft
  references it**, and its replacement is signed with the **same fingerprint**.
  Deleting a tag that a release points at is the attack this process exists to
  detect, not a recovery step.

## Failure modes

| Symptom | Action |
|---|---|
| `main` is not green | Fix `main`; do not bypass. |
| `release/vX` already exists | Inspect the open release PR; do not force-push. |
| `vX` already exists | A retry reuses the tag only when it verifies and points at the verified commit; otherwise `sign-tag` refuses with a named code. A tag without a release is a retry, not a published release. |
| `TAG-EXISTS-MISMATCH` | A tag with this version exists and points at a different commit. Stop and investigate; a published tag is never moved. |
| `KEY-EXPORT-EMPTY` | The fingerprint did not name an imported key, so `gpg --armor --export` produced nothing. The release refuses instead of shipping an empty key asset; check that `RELEASE_GPG_FINGERPRINT` matches the imported secret key. |
| `KEY-EXPORT-NOT-A-KEY` / `KEY-EXPORT-PRIVATE` / `KEY-EXPORT-FINGERPRINT` / `KEY-EXPORT-MULTI-UID` / `KEY-EXPORT-NO-UID` | The inline key-export guard in the `sign-tag` step refused the exported asset: it is not exactly one armored public key block (junk before or after the armor is also refused), it contains a private-key block, its fingerprint does not equal `RELEASE_GPG_FINGERPRINT`, or it carries more than one UID / no UID. Regenerate the export from the release identity; never ship a hand-edited or multi-UID key. |
| `RELEASE-EXISTS-DRAFT` | A draft release for this version exists (a previous `mode=publish` stopped after creating it). Delete the **draft**, then re-dispatch `publish`; never delete the signed tag it points at. |
| `RELEASE-EXISTS-PUBLISHED` | The version is already published. Bump the version; do not move or delete the existing tag or release. |
| `TAG-EXISTS-UNVERIFIED` | A tag with this version exists but its signature does not verify. Stop; never re-sign or delete a tag a release may point at. |
| Fragments remain in publish mode | The release PR did not fold them; fix it. |
| A fragment repeats a bullet `CHANGELOG.md` already carries | The fold refuses: `release.py` compares each fragment's emitted bullet, after link rebasing and whitespace collapsing, with every bullet already in the changelog, and names the fragment and the `CHANGELOG.md` line. Nothing is written, no version is bumped and no fragment is deleted. Delete the fragment — the change is already published — and do not retitle it to get past the guard. |
| Two fragments in one fold repeat a bullet | The fold refuses and names both fragment files and the bullet: the same sentence twice in one release section becomes permanent history the shipped-bullet guard cannot see afterwards. The comparison is per type, on the emitted bullet without its trailing `(#N)` pull-request reference, so a `changed` and a `fixed` fragment carrying the same line still fold, while one sentence with two different references is refused. Delete one fragment or change what it says; do not retitle it to dodge the guard. Nothing is written, no version is bumped and no fragment is deleted. |
| `package.json` version differs | The release PR did not merge the bump; fix it. |
| `VERSION-INVALID` | The `version` input is not a semantic version (`MAJOR.MINOR.PATCH`, optionally `-prerelease`). The refusal happens in `verify`, before a key is imported or a tag exists, so nothing was signed and nothing was pushed; dispatch again with the fixed version. |
| SBOM generation fails | Inspect `pnpm list --json` output; do not hand-write an SBOM. |
| `sbom.py --verify` rejects the SBOM | The refusal names each component and the missing field. A component with no hash means pnpm resolved it outside the lockfile (a workspace package is marked and exempt, so it cannot reach this error); a component with no license means `node_modules/<name>/package.json` has no `license`. Fix the input; do not delete the check. |
| The release signing secret is absent | `sign-tag` refuses with `RELEASE_GPG_PRIVATE_KEY and RELEASE_GPG_FINGERPRINT are required`, so no release is published unsigned. Add the secret; do not fall back to `--target` |
| `mode=publish` stops at `sign-tag` | Until `RELEASE_GPG_PRIVATE_KEY` and `RELEASE_GPG_FINGERPRINT` are provisioned, a re-run changes nothing: the job refuses before the tag exists, so it is not a transient failure and retrying cannot succeed. The provisioning owner is named in the release runbook: it is recorded with the #211 approval for the release-signing class, and no re-run can substitute for provisioning. |
| The release PR leaves a fragment behind (same name, or a renamed copy) | CI fails: `test_release_fold_matches_base_fragments.py` detects the release PR by the `package.json` version bump, matches leftover fragments by name **and** by body, and names both. Publish also refuses on leftovers (`release.yml`), but that is the backstop, not the first signal. |
| The release PR's changelog was edited by hand (an entry dropped, added or reworded) | CI fails: `test_release_fold_matches_base_fragments.py` recomputes the fold from the base branch's fragments and prints the diff. The release PR's section is generated, so a hand edit is a defect, not a ticket to re-review. |

## Scripts

- `.github/scripts/release.py` — fold, insert, bump, notes; tested in
  `test_release.py`. No network and no git.
- `.github/scripts/sbom.py` — deterministic CycloneDX 1.5 from the pnpm list;
  tested in `test_sbom.py`. The root component is metadata, not a dependency.
  `--verify sbom.json` is the gate the workflow runs before attesting: purl form,
  one hash per registry component, one license per component, an edge only to a
  component the document contains, and at least one edge when it lists several.
  A workspace package (a project with a `path` in the `pnpm list` input) carries
  `latent:source=workspace` in place of a registry hash; no other component is
  exempt, so a lockfile this reader cannot parse is refused rather than relabelled.
  A hash proves the lockfile's `integrity`, not the installed bytes; a missing
  upstream license stays `NOASSERTION`; a name without one lockfile version is
  omitted.
- `.github/scripts/release.py --sha256sums FILE...` — the checksum manifest, in
  `sha256sum -c` format; tested in `test_release_sums.py`; attested with the
  archive and the SBOM, so a manifest carries its own provenance.

Both scripts are stdlib-only. The workflows themselves are exercised only on
GitHub; the scripts are exercised in `gate-tests` and in `pnpm check`.
