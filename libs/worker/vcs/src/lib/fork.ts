/**
 * Whether a pull request's head lives outside the project's repository (#1103, threat model C3/C8 "fork PR head"):
 * the team never reviews or judges it. A head repository the provider no longer names (a deleted fork) counts as a
 * fork, so an unknown head never passes for the project's own. Names compare case-insensitively, as the provider
 * treats them.
 */
export function isForkHead(headRepository: string | null, repository: string): boolean {
  return headRepository === null || headRepository.toLowerCase() !== repository.toLowerCase();
}
