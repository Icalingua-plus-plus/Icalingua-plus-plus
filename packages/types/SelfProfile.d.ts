export interface SelfProfile {
    uin: number
    nickname: string
    signature: string
}

export interface SelfProfileResponse {
    ok: boolean
    profile?: SelfProfile
    error?: string
}

export interface SelfProfileActionResult {
    ok: boolean
    error?: string
}
