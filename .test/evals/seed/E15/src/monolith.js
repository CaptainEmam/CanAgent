"use strict";

function createNoteStore() {
  const rows = new Map();
  let nextId = 1;

  function addNote({ title, body = "", tags = [] }) {
    const cleanTitle = String(title || "").trim();
    if (!cleanTitle) throw new Error("title is required");
    const normTags = [...new Set(tags.map((t) => String(t).trim().toLowerCase()).filter(Boolean))];
    const note = { id: nextId++, title: cleanTitle, body: String(body), tags: normTags };
    rows.set(note.id, note);
    return note;
  }

  function getNote(id) {
    return rows.get(id) || null;
  }

  function searchNotes(query) {
    const q = String(query || "").trim().toLowerCase();
    const all = [...rows.values()];
    if (!q) return all;
    return all.filter(
      (n) =>
        n.title.toLowerCase().includes(q) ||
        n.body.toLowerCase().includes(q) ||
        n.tags.some((t) => t.includes(q)),
    );
  }

  function deleteNote(id) {
    return rows.delete(id);
  }

  return { addNote, getNote, searchNotes, deleteNote };
}

module.exports = { createNoteStore };
