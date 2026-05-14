import { apiFetch } from '@/lib/api';

export async function saveFaceEmbeddings(studentId: string, embeddings: number[][]): Promise<void> {
    await apiFetch<void>(
        `/students/${encodeURIComponent(studentId)}/face-embeddings`,
        {
            method: 'PUT',
            body: JSON.stringify({ embeddings }),
        },
    );
}

export async function getFaceStatus(studentId: string): Promise<boolean> {
    try {
        const data = await apiFetch<{ registered: boolean }>(
            `/students/${encodeURIComponent(studentId)}/face-status`,
        );
        return data?.registered === true;
    } catch {
        return false;
    }
}
