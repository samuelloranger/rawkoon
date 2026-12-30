/// The activity-feed types the app words; a type this build doesn't know gets the generic row.
public enum ActivityKind: String, CaseIterable, Sendable {
    case mediaGrab = "media_grab"
    case bookGrab = "book_grab"
    case mediaDeleted = "media_deleted"
    case bookDeleted = "book_deleted"
    case appUpdated = "app_updated"
    case cronJobEnded = "cron_job_ended"
    case cronJobSkipped = "cron_job_skipped"
    case integrationUpdated = "integration_updated"
    case adminTriggeredJob = "admin_triggered_job"
    case pushEnabled = "notification_welcome_sent"
    case pushDisabled = "notification_unsubscribed"
}
