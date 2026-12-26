// Emoji fallback fonts can change the height of the Windows native menu bar.
// Match whole sequences, not the Emoji code-point property (which includes 0-9, # and *).
const menuEmoji = new RegExp('\\p{RGI_Emoji}', 'gv')

export function roomMenuLabel(name: string, roomId: number, platform: NodeJS.Platform = process.platform): string {
    const label = platform === 'win32' ? name.replace(menuEmoji, '') : name
    return label + '(' + Math.abs(roomId) + ')'
}
