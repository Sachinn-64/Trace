export function findUser(id: string) {
  if (id === '') return null
  return { name: id }
}
