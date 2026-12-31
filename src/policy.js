// Shared by the host and the panel. An unresolved receipt holds only its
// task, even when the next action would use a different service.
export function pendingFor(board, key) {
  return board.jobs.some(job => job.task === key && job.status === 'uncertain')
}

export const canWrite = permission => ['unknown', 'granted', 'verified'].includes(permission)
