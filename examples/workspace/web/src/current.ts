// The workspace this tab is looking at: the name of its sync actor.
export const workspace = new URLSearchParams(location.search).get('workspace') ?? 'workspaces/design-team'
