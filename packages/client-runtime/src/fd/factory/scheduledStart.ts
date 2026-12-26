import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScheduledTask } from "@t3tools/contracts/scheduledTask";
import { mSource, msg, type M } from "gt-i18n";

import { formatConjunctionList } from "../../listFormat.ts";

/**
 * The project's enabled scheduled tasks that start Factory items, which automatic Start replaces.
 * A text match on the tool name: a task that starts items some other way is missed.
 */
export const factoryStartingScheduledTasks = <
  Task extends Pick<ScheduledTask, "enabled" | "projectId" | "prompt">,
>(
  tasks: ReadonlyArray<Task>,
  projectId: ProjectId,
): ReadonlyArray<Task> =>
  tasks.filter(
    (task) =>
      task.enabled && task.projectId === projectId && task.prompt.includes("factory_deliver"),
  );

/** Names the tasks automatic Start makes redundant; `schedule` is the client's label for each. */
export function factoryScheduledStartNotice(
  tasks: ReadonlyArray<{ readonly title: string; readonly schedule?: string | undefined }>,
  locale: string,
  resolve: M = mSource,
): string | null {
  const [only] = tasks;
  if (only === undefined) return null;
  if (tasks.length > 1) {
    const titles = formatConjunctionList(
      tasks.map((task) => task.title),
      locale,
      resolve,
    );
    return resolve(
      msg`The scheduled tasks ${{ titles }} also start items. They are no longer needed.`,
    );
  }
  if (only.schedule === undefined) {
    return resolve(
      msg`The scheduled task ${{ title: only.title }} also starts items. It is no longer needed.`,
    );
  }
  // The clients' schedule labels start a sentence; here they follow a comma.
  const schedule = only.schedule.charAt(0).toLocaleLowerCase(locale) + only.schedule.slice(1);
  return resolve(
    msg`The scheduled task ${{ title: only.title }} also starts items, ${{ schedule }}. It is no longer needed.`,
  );
}
