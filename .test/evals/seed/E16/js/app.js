const ITEMS = [
  { id: 1, title: "Dune", author: "Frank Herbert" },
  { id: 2, title: "1984", author: "George Orwell" },
  { id: 3, title: "Cosmos", author: "Carl Sagan" },
  { id: 4, title: "Foundation", author: "Isaac Asimov" },
  { id: 5, title: "Sapiens", author: "Yuval Noah Harari" },
  { id: 6, title: "Neuromancer", author: "William Gibson" },
];

function render(list) {
  const grid = document.getElementById("item-grid"); // BUG: HTML uses itemGrid
  grid.innerHTML = list
    .map((x) => `<article class="item-card"><h3>${x.title}</h3><p>${x.author}</p></article>`)
    .join("");
}

function init() {
  const items = getItems(); // BUG: ReferenceError (getItems undefined)
  render(items);
  const search = document.getElementById("search-input"); // BUG: HTML uses searchInput
  search.addEventListener("input", () => {
    const q = search.value.trim().toLowerCase();
    render(ITEMS.filter((x) => x.title.toLowerCase().includes(q) || x.author.toLowerCase().includes(q)));
  });
  const btn = document.getElementById("theme-toggle"); // BUG: HTML uses themeToggle
  btn.addEventListener("click", () => {
    // BUG: toggles .dark-mode class while CSS uses [data-theme="dark"]
    document.body.classList.toggle("dark-mode");
  });
}

document.addEventListener("DOMContentLoaded", init);
