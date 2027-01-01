type MiraiTg = {
    type?: 'tg'
    tgUid?: number
    avatarMd5?: string
    avatarUrl?: string
    noSplitSender?: boolean
    version?: 2
}

export type HikariaMiraiPayload = {
    v?: number
    markdown?: string
}

type MessageMirai = {
    eqq?: MiraiTg
    hikaria?: HikariaMiraiPayload
    hikari?: HikariaMiraiPayload
}

export default MessageMirai
