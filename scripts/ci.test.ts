import { expect, test } from "bun:test";

async function workflow(name: string) {
  const file = Bun.file(new URL(`../.github/workflows/${name}.yml`, import.meta.url));
  return Bun.YAML.parse(await file.text());
}

test("CI runs isolated tests on the Bun version used by every Docker stage", async () => {
  const dockerfile = await Bun.file(new URL("../Dockerfile", import.meta.url)).text();
  const versions = [...dockerfile.matchAll(/^FROM oven\/bun:(\d+\.\d+\.\d+)(?:-slim)?(?:\s|$)/gm)];
  const bunVersion = versions[0]?.[1];
  expect(bunVersion).toBeDefined();
  expect(versions).toHaveLength(dockerfile.match(/^FROM /gm)?.length ?? 0);
  expect(new Set(versions.map((match) => match[1]))).toEqual(new Set([bunVersion]));

  expect(await workflow("ci")).toMatchObject({
    jobs: {
      check: {
        steps: expect.arrayContaining([
          { uses: "oven-sh/setup-bun@v2", with: { "bun-version": bunVersion } },
          { run: "bun run test:ci" },
        ]),
      },
    },
  });
});

test("publish checks the same revision it builds and waits for the CI gate", async () => {
  const revision = "${{ inputs.ref || github.sha }}";
  const publish = await workflow("publish");
  expect(publish).toMatchObject({
    jobs: {
      gate: { uses: "./.github/workflows/ci.yml", with: { ref: revision, suite: "gate" } },
      suites: { uses: "./.github/workflows/ci.yml", with: { ref: revision, suite: "suites" } },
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
        needs: ["gate", "build"],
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
  const ci = (await workflow("ci")) as {
    jobs: { check: { steps: { name?: string; run?: string }[] } };
  };
  const guard = ci.jobs.check.steps.find((step) => step.name === "Verify the requested revision was checked out");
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
