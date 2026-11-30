import { beforeEach, expect, mock, test } from "bun:test";
import type { Conn } from "../db/client";

const state = {
  rows: [] as unknown[][],
};

mock.module("../util", () => ({ now: () => 1_700_000_000 }));

mock.module("./repo", () => ({
  insertAudit: async (row: unknown) => {
    state.rows.push([row]);
  },
  insertAuditTx: async (conn: unknown, row: unknown) => {
    state.rows.push([conn, row]);
  },
}));

const { audit, auditManyTx, auditTx } = await import("./audit");

const actor = { id: 7, username: "moderator" };
const conn = { label: "transaction" } as unknown as Conn;

beforeEach(() => {
  state.rows = [];
});

test("an audit entry fills defaults and stamps the current time", async () => {
  await audit(actor, { action: "user.ban" });

  expect(state.rows).toEqual([
    [
      {
        actorId: 7,
        actorName: "moderator",
        action: "user.ban",
        targetType: "",
        targetId: null,
        targetLabel: "",
        subjectId: null,
        note: "",
        data: "{}",
        createdAt: 1_700_000_000,
      },
    ],
  ]);
});

test("labels and notes are trimmed and capped, and data is serialised", async () => {
  await audit(
    { id: null, username: "system" },
    {
      action: "catalogue.merge",
      targetType: "artist",
      targetId: 12,
      label: "x".repeat(301),
      subjectId: 4,
      note: `  ${"n".repeat(1001)}  `,
      data: { from: 12, to: 13 },
    }
  );

  const [row] = state.rows[0] as [{ targetLabel: string; note: string; data: string; actorId: number }];
  expect(row.actorId).toBeNull();
  expect(row.targetLabel).toHaveLength(300);
  expect(row.note).toHaveLength(1000);
  expect(row.note).not.toStartWith(" ");
  expect(row.data).toBe('{"from":12,"to":13}');
});

test("transaction writes pass the connection through", async () => {
  await auditTx(conn, actor, { action: "user.role", note: "promoted" });
  await auditManyTx(conn, actor, [
    { action: "tag.delete", targetType: "tag", targetId: 1 },
    { action: "tag.delete", targetType: "tag", targetId: 2 },
  ]);

  expect(state.rows[0]).toEqual([
    conn,
    {
      actorId: 7,
      actorName: "moderator",
      action: "user.role",
      targetType: "",
      targetId: null,
      targetLabel: "",
      subjectId: null,
      note: "promoted",
      data: "{}",
      createdAt: 1_700_000_000,
    },
  ]);
  const many = state.rows[1] as [Conn, { action: string; targetId: number }[]];
  expect(many[0]).toBe(conn);
  expect(many[1].map((entry) => [entry.action, entry.targetId])).toEqual([
    ["tag.delete", 1],
    ["tag.delete", 2],
  ]);
});
