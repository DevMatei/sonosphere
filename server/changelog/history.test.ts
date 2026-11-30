import { expect, test } from "bun:test";
import { parseGitHistory } from "./history";

type Commit = {
  hash: string;
  committedAt: string;
  author: string;
  subject: string;
  numstat?: string;
};

const commit = ({ hash, committedAt, author, subject, numstat = "" }: Commit) =>
  `\0${hash}\0${committedAt}\0${author}\0${subject}\0\n${numstat}\n`;

test("parses multiple entries and sums their numstat counters", () => {
  const log = [
    commit({
      hash: "a".repeat(40),
      committedAt: "2026-01-02T03:04:05+00:00",
      author: "Ada",
      subject: "Add the changelog",
      numstat: "10\t2\tserver/changelog/repo.ts\n3\t0\tserver/changelog/routes.ts",
    }),
    commit({
      hash: "b".repeat(40),
      committedAt: "2026-01-03T00:00:00Z",
      author: "Bob",
      subject: "Fix a count",
      numstat: "1\t4\tserver/changelog/history.ts",
    }),
  ].join("");

  expect(parseGitHistory(log)).toEqual([
    {
      hash: "a".repeat(40),
      committedAt: "2026-01-02T03:04:05+00:00",
      author: "Ada",
      subject: "Add the changelog",
      additions: 13,
      deletions: 2,
    },
    {
      hash: "b".repeat(40),
      committedAt: "2026-01-03T00:00:00Z",
      author: "Bob",
      subject: "Fix a count",
      additions: 1,
      deletions: 4,
    },
  ]);
});

test("returns nothing for empty or incomplete input", () => {
  expect(parseGitHistory("")).toEqual([]);
  expect(parseGitHistory("\0")).toEqual([]);
  expect(parseGitHistory("\0hash\0date\0author\0subject")).toEqual([]);
});

test("ignores binary and malformed numstat lines but keeps the entry", () => {
  const log = commit({
    hash: "c".repeat(40),
    committedAt: "2026-01-04T00:00:00Z",
    author: "Cleo",
    subject: "Update an image",
    numstat: "-\t-\tpublic/logo.png\ngarbage\n4\t5\tserver/changelog/history.ts",
  });

  expect(parseGitHistory(log)).toEqual([
    {
      hash: "c".repeat(40),
      committedAt: "2026-01-04T00:00:00Z",
      author: "Cleo",
      subject: "Update an image",
      additions: 4,
      deletions: 5,
    },
  ]);
});
