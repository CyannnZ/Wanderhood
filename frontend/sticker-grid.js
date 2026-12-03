// All choices are made in projected map space, independently of the viewport.
function createStickerGrid(places, project) {
  const levels = [];
  const maxDepth = 7;
  const key = (column, row) => column + "," + row;
  const compareId = (a, b) => a.id < b.id ? -1 : Number(a.id > b.id);
  const points = places.map(place => {
    const [x, y] = project(place);
    return {place, x, y};
  });

  function choose(cell, width, cells) {
    const centerX = (cell.column + 0.5) * width;
    const centerY = (cell.row + 0.5) * width;
    const covered = cell.members.filter(p => p.place.markerPhoto || p.place.photo);
    const candidates = (covered.length ? covered : cell.members).map(p => ({
      place: p.place, distance: Math.hypot(p.x - centerX, p.y - centerY)
    }));
    const byRating = (a, b) => (b.place.rating ?? -1) - (a.place.rating ?? -1)
      || compareId(a.place, b.place);
    candidates.sort((a, b) => a.distance - b.distance || byRating(a, b));
    const shortlist = candidates.slice(0, 3);
    const counts = new Map();
    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        const neighbor = cells.get(key(cell.column + dx, cell.row + dy))?.place;
        if (neighbor) counts.set(neighbor.category, (counts.get(neighbor.category) || 0) + 1);
      }
    }
    const least = Math.min(...shortlist.map(p => counts.get(p.place.category) || 0));
    const diverse = shortlist.filter(p => (counts.get(p.place.category) || 0) === least);
    // Within 1% of a cell width, distance is effectively a tie at this zoom.
    return diverse.filter(p => p.distance <= diverse[0].distance + width * 0.01)
      .sort(byRating)[0].place;
  }

  function level(depth) {
    if (levels[depth]) return levels[depth];
    const parents = depth ? level(depth - 1).cells : null;
    const width = 56 / 2 ** depth;
    const cells = new Map();
    for (const p of points) {
      const column = Math.floor(p.x / width), row = Math.floor(p.y / width);
      const id = key(column, row);
      let cell = cells.get(id);
      if (!cell) {
        cell = {column, row, members: [], place: null};
        cells.set(id, cell);
      }
      cell.members.push(p);
    }
    // Seed inherited and unambiguous choices before choosing flexible neighbors.
    const undecided = [];
    for (const cell of cells.values()) {
      const parent = parents?.get(key(Math.floor(cell.column / 2), Math.floor(cell.row / 2)));
      if (cell.members.length === 1) cell.place = cell.members[0].place;
      else if (parent && cell.members.some(p => p.place === parent.place)) cell.place = parent.place;
      else undecided.push(cell);
    }
    undecided.sort((a, b) => a.row - b.row || a.column - b.column);
    for (const cell of undecided) cell.place = choose(cell, width, cells);
    return levels[depth] = {width, cells};
  }

  return {
    revealZoom(place) {
      const [x, y] = project(place);
      // Start at neighborhood scale and zoom closer if another pin represents this cell.
      for (let depth = 4; depth < maxDepth; depth++) {
        const {width, cells} = level(depth);
        const cell = cells.get(key(Math.floor(x / width), Math.floor(y / width)));
        if (!cell || cell.place === place) return 2 ** depth;
      }
      return 2 ** maxDepth;
    },
    visible(depth, left, top, right, bottom) {
      const {width, cells} = level(Math.min(maxDepth, depth));
      const visible = [];
      for (let col = Math.floor(left / width); col <= Math.floor(right / width); col++) {
        for (let row = Math.floor(top / width); row <= Math.floor(bottom / width); row++) {
          const cell = cells.get(key(col, row));
          if (cell) visible.push(cell);
        }
      }
      return visible;
    },
    companions(place, depth) {
      const [x, y] = project(place);
      const {width, cells} = level(depth);
      const cell = cells.get(key(Math.floor(x / width), Math.floor(y / width)));
      // At maximum zoom, very close but distinct pins must also remain accessible.
      return (cell?.members || []).filter(p => p.place !== place &&
        (depth === maxDepth || (p.x === x && p.y === y))).map(p => p.place)
        .sort((a, b) => a.name.localeCompare(b.name) || compareId(a, b));
    }
  };
}

function stickerDensityScale(count) {
  if (count >= 10) return 1.16;
  if (count >= 5) return 1.12;
  return count >= 2 ? 1.06 : 1;
}
