import deployment from "../../../src-tauri/declarations/deployment-services.json" with {
  type: "json",
};
const deploymentActivities = new Set([...deployment.ui.activities, deployment.ui.workflowActivity]);
export function isDeploymentActivity(text: string): boolean {
  return deploymentActivities.has(text);
}

export function hasDeploymentActivity(session?: {
  activities: readonly { text: string }[];
}): boolean {
  return session?.activities.some((activity) => isDeploymentActivity(activity.text)) ?? false;
}
