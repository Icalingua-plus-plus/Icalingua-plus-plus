import path from 'path'
import { faceIdToLottie } from '@icalingua/types/LottieFaceType'

export const getLottiePath = (faceId: string, resultId?: string) => {
    // @ts-ignore
    const faceDir = path.join(__static, 'qlottie', faceId)
    return path.join(faceDir, resultId ? `${faceId}_${resultId}.json` : `${faceId}.json`)
}

export default (msgText: string, time: number, result?: boolean): string | undefined => {
    const idMatch = msgText.match(/^\[QLottie: (\d+)\,(\d+)\]$/) || msgText.match(/^\[QLottie: (\d+)\,(\d+)\,(\d+)\]$/)
    if (idMatch) {
        const lottie = faceIdToLottie.get(parseInt(idMatch[2]))
        if (lottie) {
            if (lottie.lottieType === 3 && idMatch[3]) {
                result = true
            }
            return getLottiePath(idMatch[2], result ? idMatch[3] : undefined)
        }
        return getLottiePath(idMatch[2], result ? idMatch[3] : undefined)
    }
}
