export type AgentRecord = {
    agent_id: number;
    agent_type: string;
    kwargs: Record<string, any>;
};

export type AgentClassInfo = {
    type: string;
    class_name: string;
    description?: string;
    is_custom?: boolean;
};

export type AgentFormValues = {
    agent_id: number;
    agent_type: string;
    name: string;
    profile_json: string;
    kwargs_json: string;
};

export const jsonStringify = (value: any) => JSON.stringify(value ?? {}, null, 2);

export const parseJsonObject = (value: string, label: string) => {
    try {
        const parsed = JSON.parse(value || '{}');
        if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') {
            throw new Error(`${label} must be a JSON object`);
        }
        return parsed;
    } catch (error) {
        throw new Error(`${label}: ${error instanceof Error ? error.message : String(error)}`);
    }
};

const SHARED_JIUWEN_KWARG_KEYS = [
    'jiuwenclaw_ws_url',
    'channel_id',
    'mode',
    'trusted_dirs',
    'enable_memory',
    'experiment_context',
    'request_timeout',
] as const;

export const pickSharedJiuwenKwargs = (kwargs: Record<string, unknown> | undefined) => {
    const shared: Record<string, unknown> = {};
    if (!kwargs) return shared;
    SHARED_JIUWEN_KWARG_KEYS.forEach((key) => {
        if (key in kwargs) {
            shared[key] = kwargs[key];
        }
    });
    return shared;
};

const nameKey = (value: unknown) => String(value || '').normalize('NFKC').trim().toLowerCase();

export function nameTaken(agents: AgentRecord[], name: string, except?: number) {
    return agents.some(agent => agent.agent_id !== except &&
        nameKey(agent.kwargs?.name || agent.kwargs?.profile?.name) === nameKey(name));
}

export function copyResident(source: AgentRecord, agents: AgentRecord[], suggestion: string): AgentRecord {
    const id = Math.max(0, ...agents.map(agent => agent.agent_id)) + 1;
    let name = suggestion;
    let suffix = 2;
    while (nameTaken(agents, name)) name = `${suggestion} ${suffix++}`;
    const { profile, skill_ids, common_skill_ids, enable_skill_runtime } = source.kwargs;
    // Start a fresh resident using the same connection settings and an independent copy of the profile.
    const kwargs = structuredClone({
        ...pickSharedJiuwenKwargs(source.kwargs),
        skill_ids, common_skill_ids, enable_skill_runtime,
        id, name, profile: { ...profile, name },
    });
    if (source.agent_type === 'JiuwenClawAgent' || source.kwargs.session_id) {
        const nonce = Array.from(crypto.getRandomValues(new Uint32Array(4))).join('_');
        return { agent_id: id, agent_type: source.agent_type, kwargs: { ...kwargs, session_id: `god_${nonce}_agent_${id}` } };
    }
    return { agent_id: id, agent_type: source.agent_type, kwargs };
}

export const buildAgentFromForm = (values: AgentFormValues): AgentRecord => {
    const profile = parseJsonObject(values.profile_json, 'profile_json');
    const extraKwargs = parseJsonObject(values.kwargs_json, 'kwargs_json');
    profile.name = profile.name || values.name;
    return {
        agent_id: Number(values.agent_id),
        agent_type: values.agent_type,
        kwargs: {
            ...extraKwargs,
            id: Number(values.agent_id),
            name: values.name,
            profile,
        },
    };
};
