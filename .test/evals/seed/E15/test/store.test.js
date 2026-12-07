"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { createNoteStore } = require("../src/index");

test("note store CRUD + tag normalization + search", () => {
  const store = createNoteStore();
  assert.throws(() => store.addNote({ title: "   " }), /title is required/);

  const n1 = store.addNote({ title: "Architecture", body: "Modular layers", tags: [" Work ", "work", "Design"] });
  assert.deepEqual(n1.tags, ["work", "design"]);
  assert.equal(store.getNote(n1.id).title, "Architecture");

  const n2 = store.addNote({ title: "Groceries", body: "Milk and eggs", tags: ["home"] });
  assert.equal(store.searchNotes("design").length, 1);
  assert.equal(store.searchNotes("milk")[0].id, n2.id);
  assert.equal(store.searchNotes("").length, 2);

  assert.equal(store.deleteNote(n1.id), true);
  assert.equal(store.getNote(n1.id), null);
  assert.equal(store.deleteNote(n1.id), false);
});
