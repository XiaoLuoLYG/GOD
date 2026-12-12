export type MapIssue = {
    group: 'manifest' | 'assets' | 'anchors' | 'collisions' | 'routes' | 'interactions';
    code?: string;
    location_id?: string;
    target_id?: string;
    interaction_id?: string;
    field?: string;
};

export function repairGroups(issues: MapIssue[]): Record<string, MapIssue[]> {
    const entrances = new Set(issues
        .filter(issue => issue.group === 'anchors' || issue.code === 'blocked')
        .map(issue => issue.location_id).filter(Boolean));
    const groups: Record<string, MapIssue[]> = {};
    for (const issue of issues) {
        // A single invalid entrance can invalidate all routes from a hub.
        if (issue.group === 'routes' &&
            (entrances.has(issue.location_id) || entrances.has(issue.target_id))) continue;
        (groups[issue.group] ??= []).push(issue);
    }
    return groups;
}
