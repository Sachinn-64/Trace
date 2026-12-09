import { findUser as lookup } from './users.js'

export function displayName(id: string) {
  return lookup(id)?.name
}
