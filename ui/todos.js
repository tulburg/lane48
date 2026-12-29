export const TODO_STATUS = { pending: "Pending", in_progress: "In progress", completed: "Completed" };

// Older sessions saved display text as the tool output. Keep the original output available
// if any line does not match that format.
export function checklist(item) {
  if (Array.isArray(item.todos)) return { tasks: item.todos };
  if (!item.output || item.output === "No to-dos") return { tasks: [] };
  const tasks = [];
  let legacyOutput;
  for (const line of item.output.split("\n")) {
    const [, label, task] = line.match(/^(Pending|In progress|Completed) · (.+)$/) ?? [];
    const status = Object.keys(TODO_STATUS).find((key) => TODO_STATUS[key] === label);
    if (status && task.trim()) tasks.push({ task, status });
    else legacyOutput = item.output;
  }
  return { tasks, legacyOutput };
}

// Descriptions identify the tasks across snapshots. Compare counts so identical
// descriptions can appear more than once without reorder-only updates reporting them again.
export function completedTodos(previous, current) {
  const alreadyCompleted = new Map();
  for (const { task, status } of previous) {
    if (status === "completed") alreadyCompleted.set(task, (alreadyCompleted.get(task) ?? 0) + 1);
  }
  const completed = [];
  for (const { task, status } of current) {
    if (status !== "completed") continue;
    const prior = alreadyCompleted.get(task) ?? 0;
    if (prior) alreadyCompleted.set(task, prior - 1);
    else completed.push(task);
  }
  return completed;
}
