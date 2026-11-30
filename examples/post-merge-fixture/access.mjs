export function canRead(viewer, owner) {
  return viewer.id === owner.id;
}
