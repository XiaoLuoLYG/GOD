export type SyncReceipt = {
    phase: 'blocked' | 'refresh' | 'complete';
    status: string;
    count: number;
    detail?: string;
};

// The fetch helpers include the HTTP code and response body. Only surface short, public details.
export function responseDetail(error: unknown): string {
    const match = error instanceof Error && /^(\d{3}) [^:]*: (.*)$/s.exec(error.message);
    if (!match) return '';
    const code = `HTTP ${match[1]}`;
    try {
        const { detail } = JSON.parse(match[2]);
        if (typeof detail === 'string' && detail.length <= 200 &&
            !/[\r\n]|api[_ -]?key|bearer |secret|token|sk-|https?:\/\/|password|traceback/i.test(detail)) {
            return `${code} · ${detail}`;
        }
    } catch {
        // A proxy can send HTML instead of an API error.
    }
    return code;
}

export async function syncResidents(
    readStatus: () => Promise<string>,
    addResidents: () => Promise<number>,
    refresh: () => Promise<void>,
    previous?: SyncReceipt,
): Promise<SyncReceipt> {
    let status = 'offline';
    let count = 0;
    if (previous?.phase === 'refresh') {
        ({ status, count } = previous);
    } else {
        try {
            status = await readStatus();
            if (status !== 'waiting') return { phase: 'blocked', status, count };
            count = await addResidents();
        } catch (error) {
            return { phase: 'blocked', status, count, detail: responseDetail(error) };
        }
    }
    try {
        await refresh();
        return { phase: 'complete', status, count };
    } catch (error) {
        return { phase: 'refresh', status, count, detail: responseDetail(error) };
    }
}
