/** Mail sync notices ZeroAgent broadcasts to the app's open tabs; chat frames belong to the chat library. */
export enum OutgoingMessageType {
  Mail_List = 'zero_mail_list_threads',
  Mail_Get = 'zero_mail_get_thread',
  User_Topics = 'zero_user_topics',
  Mail_SyncStatus = 'zero_mail_sync_status',
  Mail_Count = 'zero_mail_count',
  /** The mailbox's send pool changed (lib/usage). */
  Mail_Usage = 'zero_mail_usage',
}

export type OutgoingMessage =
  | { type: OutgoingMessageType.Mail_SyncStatus }
  | { type: OutgoingMessageType.Mail_Count }
  /** No payload, ever: it only says the pool moved; meters fetch the numbers themselves. */
  | { type: OutgoingMessageType.Mail_Usage }
  | { type: OutgoingMessageType.Mail_List; folder: string }
  | { type: OutgoingMessageType.Mail_Get; threadId: string }
  | { type: OutgoingMessageType.User_Topics };
