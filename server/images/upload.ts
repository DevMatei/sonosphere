export async function uploadWithCleanup<T>(
  key: string,
  upload: () => Promise<T>,
  remove: (key: string) => Promise<void>
): Promise<T> {
  try {
    return await upload();
  } catch (error) {
    await remove(key).catch(() => {});
    throw error;
  }
}
