import { expect, test } from "bun:test";

async function setupAction() {
  const file = Bun.file(new URL("../.github/actions/setup-ci/action.yml", import.meta.url));
  return Bun.YAML.parse(await file.text()) as { runs: { steps: { name?: string; run?: string }[] } };
}

async function workflow(name: string) {
  const file = Bun.file(new URL(`../.github/workflows/${name}.yml`, import.meta.url));
  return Bun.YAML.parse(await file.text());
}

test("CI runs parallel, isolated tests on the Bun version used by every Docker stage", async () => {
  const dockerfile = await Bun.file(new URL("../Dockerfile", import.meta.url)).text();
  const versions = [...dockerfile.matchAll(/^FROM oven\/bun:(\d+\.\d+\.\d+)(?:-slim)?(?:\s|$)/gm)];
  const bunVersion = versions[0]?.[1];
  expect(bunVersion).toBeDefined();
  expect(versions).toHaveLength(dockerfile.match(/^FROM /gm)?.length ?? 0);
  expect(new Set(versions.map((match) => match[1]))).toEqual(new Set([bunVersion]));

  const manifest = await Bun.file(new URL("../package.json", import.meta.url)).json();
  expect(manifest.scripts["test:ci"]).toBe('env -i PATH="$PATH" HOME="$HOME" bun --no-env-file test --parallel=2');

  expect(await setupAction()).toMatchObject({
    runs: { steps: expect.arrayContaining([{ uses: "oven-sh/setup-bun@v2", with: { "bun-version": bunVersion } }]) },
  });
  expect(await workflow("ci")).toMatchObject({
    jobs: {
      "unit-tests": {
        steps: expect.arrayContaining([
          expect.objectContaining({ uses: "./.github/actions/setup-ci" }),
          expect.objectContaining({ run: "bun run test:ci --reporter=junit --reporter-outfile=junit.xml" }),
          expect.objectContaining({ uses: "./.github/actions/test-report", if: "${{ !cancelled() }}" }),
        ]),
      },
    },
  });
});

test("publish checks the same revision it builds and waits for CI to pass", async () => {
  const revision = "${{ inputs.ref || github.sha }}";
  const publish = await workflow("publish");
  expect(publish).toMatchObject({
    jobs: {
      check: { uses: "./.github/workflows/ci.yml", with: { ref: revision } },
      build: {
        steps: expect.arrayContaining([
          expect.objectContaining({
            uses: expect.stringMatching(/^actions\/checkout@/),
            with: expect.objectContaining({ ref: revision }),
          }),
          expect.objectContaining({
            with: expect.objectContaining({ "build-args": "GIT_SHA=${{ steps.meta.outputs.sha }}" }),
          }),
        ]),
      },
      publish: {
        needs: ["check", "build"],
        steps: expect.arrayContaining([
          expect.objectContaining({
            env: expect.objectContaining({ SHA: revision }),
            run: expect.stringContaining('imagetools create -t "$repo:$SHA" "$repo@$DIGEST"'),
          }),
        ]),
      },
    },
  });

  expect(await workflow("ci")).toMatchObject({
    jobs: {
      check: {
        steps: expect.arrayContaining([
          expect.objectContaining({
            uses: expect.stringMatching(/^actions\/checkout@/),
            with: expect.objectContaining({ ref: "${{ inputs.ref }}" }),
          }),
        ]),
      },
    },
  });
});

test("reusable CI rejects a moving ref and a SHA that differs from HEAD", async () => {
  const action = await setupAction();
  const guard = action.runs.steps.find((step) => step.name === "Verify the requested revision was checked out");
  if (!guard?.run) throw new Error("Reusable CI is missing the revision check");

  const cwd = new URL("../", import.meta.url).pathname;
  const head = Bun.spawnSync(["git", "rev-parse", "HEAD"], { cwd });
  expect(head.exitCode).toBe(0);

  for (const [sha, exitCode] of [
    [head.stdout.toString().trim(), 0],
    ["HEAD", 1],
    ["0".repeat(40), 1],
  ] as const) {
    const result = Bun.spawnSync(["bash", "-c", guard.run], { cwd, env: { ...process.env, EXPECTED_SHA: sha } });
    expect(result.exitCode).toBe(exitCode);
  }
});
