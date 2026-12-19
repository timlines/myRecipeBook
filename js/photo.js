// Shrinks a photo before upload. Redrawing it also removes hidden data such as where it was taken.
const MAX_SIDE = 1400;

export async function shrinkPhoto(file) {
    const image = new Image();
    image.src = URL.createObjectURL(file);
    try {
        await image.decode();
        const scale = Math.min(1, MAX_SIDE / Math.max(image.naturalWidth, image.naturalHeight));
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(image.naturalWidth * scale);
        canvas.height = Math.round(image.naturalHeight * scale);
        const context = canvas.getContext('2d');
        context.fillStyle = '#fff'; // JPEG has no transparency
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const blob = await new Promise((resolve) => { canvas.toBlob(resolve, 'image/jpeg', 0.8); });
        if (!blob) throw new Error();
        return blob;
    } catch {
        throw new Error('That photo could not be read. Try a JPEG or PNG.');
    } finally {
        URL.revokeObjectURL(image.src);
    }
}
