const deploymentActivities = new Set([
  "T2E · deployments",
  "T2E · cloud_builds",
  "T2E · github_actions",
  "T2E · cloud_releases",
]);

export function isDeploymentActivity(text: string): boolean {
  return deploymentActivities.has(text);
}

export function hasDeploymentActivity(session?: {
  activities: readonly { text: string }[];
}): boolean {
  return session?.activities.some((activity) => isDeploymentActivity(activity.text)) ?? false;
}
