import RawkoonKit
import SwiftUI

/// Requests lane of Activity: everyone sees their own (and others') pending/all requests;
/// admins get approve/deny actions inline.
struct RequestsView: View {
    @Environment(AppModel.self) private var model

    /// True inside the Activity tab, which owns the navigation title.
    var embedded = false

    private enum Filter: String, CaseIterable, Identifiable {
        case pending = "Pending"
        case all = "All"
        var id: String {
            rawValue
        }

        var title: LocalizedStringKey {
            switch self {
            case .pending: "Pending"
            case .all: "All"
            }
        }
    }

    @State private var filter: Filter = .pending
    @State private var requests: [MediaRequest] = []
    /// Starts true so the first frame shows the spinner, not "No requests", before the first load.
    @State private var loading = true
    @State private var errorMessage: String?
    @State private var adminNote: String?

    // Approve flow
    @State private var profileOptions: [ApprovalProfileOption] = []
    @State private var approvingRequest: MediaRequest?
    @State private var approvalSeasons: [SeasonInfo] = []
    @State private var busyRequestId: Int?
    @State private var denyTarget: MediaRequest?

    private var visibleRequests: [MediaRequest] {
        switch filter {
        case .pending: requests.filter { $0.status == "pending" }
        case .all: requests
        }
    }

    var body: some View {
        VStack(spacing: 0) {
            Picker("Filter", selection: $filter) {
                ForEach(Filter.allCases) { f in
                    Text(f.title).tag(f)
                }
            }
            .pickerStyle(.segmented)
            .padding(.horizontal, 16)
            .padding(.top, 8)

            if let adminNote {
                Text(adminNote)
                    .font(.system(.caption, design: .monospaced))
                    .foregroundStyle(Theme.muted)
                    .padding(.horizontal, 16)
                    .padding(.top, 6)
                    .transition(.rawkoonReveal)
            }

            content
        }
        .rawkoonMotion(RawkoonMotion.spring, value: adminNote)
        .readableWidth()
        .background(Theme.base)
        .standaloneTitle("Requests", embedded: embedded)
        .onAppear(perform: hydrateFromCache)
        .task { await load() }
        .onChange(of: model.isOffline) { _, offline in
            if !offline {
                Task { await load() }
            }
        }
        .sheet(item: $approvingRequest) { request in
            ProfilePickerSheet(
                options: profileOptions,
                seasons: approvalSeasons,
                requested: SeasonDraft(requestMode: request.seasonMode, seasons: request.seasons)
            ) { option, seasons in
                Task { await approve(request: request, profileId: option.id, seasons: seasons) }
            }
        }
        .rawkoonConfirm(
            "Deny this request?",
            isPresented: Binding(
                get: { denyTarget != nil },
                set: {
                    if !$0 {
                        denyTarget = nil
                    }
                }
            )
        ) {
            Button("Deny", role: .destructive) {
                if let req = denyTarget {
                    Task { await deny(request: req) }
                }
                denyTarget = nil
            }
            .requiresConnection(model.isOffline)
            Button("Cancel", role: .cancel) {
                denyTarget = nil
            }
        }
    }

    private var phase: ListLoadPhase {
        ListLoadPhase.resolve(
            loading: loading, offline: model.isOffline, failed: errorMessage != nil,
            isEmpty: requests.isEmpty, showsNothing: visibleRequests.isEmpty
        )
    }

    /// One slot, so the spinner, the empty and error states and the list crossfade.
    private var content: some View {
        ZStack {
            switch phase {
            case .loading:
                ProgressView().tint(Theme.apricot)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .transition(.rawkoonSwap)
            case .offline:
                ContentUnavailableView(
                    "You're offline",
                    systemImage: "wifi.slash",
                    description: Text("This will load when you're back online.")
                )
                .rawkoonLivingSymbol(.error)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .transition(.rawkoonSwap)
            case .failed:
                ContentUnavailableView {
                    Label("Couldn't load requests", systemImage: "exclamationmark.triangle")
                } description: {
                    Text(errorMessage ?? "")
                } actions: {
                    Button("Retry") { Task { await load() } }
                        .requiresConnection(model.isOffline)
                }
                .rawkoonLivingSymbol(.error)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .transition(.rawkoonSwap)
            case .empty:
                ContentUnavailableView(
                    "No requests",
                    systemImage: "tray",
                    description: Text(LocalizedStringKey(filter == .pending ? "No pending requests. Request a title from Discover." : "No requests yet."))
                )
                .rawkoonLivingSymbol(.empty)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .transition(.rawkoonSwap)
            case .list:
                requestList
                    .transition(.rawkoonSwap)
            }
        }
        .rawkoonMotion(RawkoonMotion.spring, value: phase)
    }

    private var requestList: some View {
        List {
            ForEach(visibleRequests) { req in
                row(req)
                    .listRowBackground(Theme.raised)
            }
        }
        // An approved or denied request leaves the Pending list with an animation; so does a filter switch.
        .rawkoonMotion(RawkoonMotion.spring, value: visibleRequests.map(\.id))
        .reportsTabBarScroll()
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .refreshable { await load() }
    }

    private func row(_ req: MediaRequest) -> some View {
        HStack(spacing: 12) {
            // Movie/TV requests navigate to detail; book requests (no tmdbId) don't.
            if req.type != "book", let tmdbId = req.tmdbId {
                NavigationLink {
                    MediaDetailView(
                        tmdbId: tmdbId,
                        mediaType: req.type == "show" ? "tv" : "movie",
                        title: req.title,
                        posterPath: req.posterUrl,
                        libraryId: nil
                    )
                    .rawkoonZoomDestination(
                        RawkoonZoom.media(tmdbId: tmdbId, mediaType: req.type == "show" ? "tv" : "movie")
                    )
                } label: {
                    rowLabel(req)
                }
                .buttonStyle(.plain)
            } else {
                rowLabel(req)
            }

            Spacer(minLength: 8)

            rowTrailing(req)
        }
        .padding(.vertical, 4)
        .swipeActions(edge: .trailing, allowsFullSwipe: false) {
            if let action = RequestDeleteAction.action(
                status: req.status, requesterId: req.requestedBy?.id,
                userId: model.session.userId, isAdmin: model.isAdmin
            ) {
                Button(action.label, action: OfflineFeedback.gate(model.isOffline) {
                    Task { await delete(request: req) }
                })
                .tint(Theme.terracotta)
            }
            if model.isAdmin, req.status == "pending" {
                Button("Deny", role: .destructive, action: OfflineFeedback.gate(model.isOffline) {
                    denyTarget = req
                })
                Button("Approve", action: OfflineFeedback.gate(model.isOffline) {
                    Task { await beginApprove(request: req) }
                })
                .tint(Theme.seed)
            }
        }
    }

    private func rowLabel(_ req: MediaRequest) -> some View {
        HStack(spacing: 12) {
            if req.type == "book" {
                BookCover(url: model.absoluteURL(req.posterUrl), size: 46, corner: 6)
            } else {
                MediaThumb(url: model.absoluteURL(req.posterUrl), width: 46)
                    .rawkoonZoomSource(req.tmdbId.map {
                        RawkoonZoom.media(tmdbId: $0, mediaType: req.type == "show" ? "tv" : "movie")
                    })
            }

            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(req.title)
                        .font(.display(16))
                        .foregroundStyle(Theme.textStrong)
                        .lineLimit(1)

                    if req.type == "book" {
                        StatusBadge(text: "Book", tint: Theme.muted)
                    }
                }

                Text(subtitle(for: req))
                    .font(.system(.caption, design: .monospaced))
                    .foregroundStyle(Theme.muted)
                    .lineLimit(1)
            }
        }
        .contentShape(Rectangle())
    }

    /// One slot, so the spinner, the approve/deny buttons and the status badge crossfade.
    private func rowTrailing(_ req: MediaRequest) -> some View {
        let face = RequestRowFace.face(
            busy: busyRequestId == req.id, canModerate: model.isAdmin && req.status == "pending", status: req.status
        )
        return ZStack(alignment: .trailing) {
            switch face {
            case .busy:
                ProgressView().tint(Theme.apricot)
                    .transition(.rawkoonSwap)
            case .moderate:
                moderationButtons(req)
                    .transition(.rawkoonSwap)
            case let .status(status):
                statusBadge(status, tint: badgeTint(status))
                    .transition(.rawkoonSwap)
            }
        }
        .rawkoonMotion(RawkoonMotion.snappy, value: face)
    }

    private func moderationButtons(_ req: MediaRequest) -> some View {
        HStack(spacing: 2) {
            Button {
                Task { await beginApprove(request: req) }
            } label: {
                Image(systemName: "checkmark")
                    .font(.scaled(15, weight: .semibold))
                    .foregroundStyle(Theme.seed)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Approve")
            .requiresConnection(model.isOffline)

            Button {
                denyTarget = req
            } label: {
                Image(systemName: "xmark")
                    .font(.scaled(15, weight: .semibold))
                    .foregroundStyle(Theme.terracotta)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Deny")
            .requiresConnection(model.isOffline)
        }
    }

    private func subtitle(for req: MediaRequest) -> String {
        let requester = req.requestedBy?.name ?? "someone"
        if req.type == "book" {
            if let author = req.author, !author.isEmpty {
                return "\(author) · requested by \(requester)"
            }
            return "requested by \(requester)"
        }
        return "\(req.year ?? 0) · requested by \(requester)"
    }

    private func badgeTint(_ status: String) -> Color {
        switch status {
        case "approved": Theme.seed
        case "denied": Theme.terracotta
        default: Theme.muted
        }
    }

    // MARK: - Networking

    private func hydrateFromCache() {
        guard requests.isEmpty, let cached = model.api()?.cached(Endpoints.requests) else { return }
        requests = cached.value.requests
    }

    private func load() async {
        guard let client = model.api() else {
            loading = false
            return
        }
        loading = true
        errorMessage = nil
        defer { loading = false }
        do {
            let response = try await client.requestsList()
            requests = response.requests
            if model.isAdmin {
                model.libraryStore.pendingRequestCount = response.requests.count { $0.status == "pending" }
            }
        } catch APIError.unauthorized {
            errorMessage = String(localized: "Sign in required.")
        } catch {
            errorMessage = String(localized: "Check your connection and try again.")
        }
    }

    private func beginApprove(request: MediaRequest) async {
        guard let client = model.api() else { return }
        adminNote = nil
        busyRequestId = request.id
        do {
            let options: [ApprovalProfileOption] =
                if request.type == "book" {
                    try await client.bookQualityProfiles().profiles.map { p in
                        var parts: [String] = []
                        if let f = p.cutoffFormat {
                            parts.append(f.uppercased())
                        }
                        if let mb = p.maxSizeMb {
                            parts.append("≤ \(mb) MB")
                        }
                        return ApprovalProfileOption(
                            id: p.id, name: p.name,
                            detail: parts.isEmpty ? nil : parts.joined(separator: " · ")
                        )
                    }
                } else {
                    try await client.qualityProfiles().profiles.map { p in
                        var parts: [String] = []
                        if let r = p.cutoffResolution {
                            parts.append("up to \(r)p")
                        }
                        if let gb = p.maxSizeGb {
                            parts.append("≤ \(gb) GB")
                        }
                        return ApprovalProfileOption(
                            id: p.id, name: p.name,
                            detail: parts.isEmpty ? nil : parts.joined(separator: " · ")
                        )
                    }
                }
            busyRequestId = nil
            if options.isEmpty {
                adminNote = String(localized: "No quality profiles configured.")
                return
            }
            profileOptions = options
            approvalSeasons = request.type == "show" ? await AppModel.loadSeasons(client, tmdbId: request.tmdbId) : []
            approvingRequest = request // presents the picker sheet via .sheet(item:)
        } catch APIError.unauthorized {
            busyRequestId = nil
            adminNote = String(localized: "Admin only.")
        } catch {
            busyRequestId = nil
            adminNote = String(localized: "Couldn't load quality profiles.")
        }
    }

    private func approve(request: MediaRequest, profileId: Int, seasons: SeasonChoice?) async {
        guard let client = model.api() else { return }
        approvingRequest = nil
        busyRequestId = request.id
        defer { busyRequestId = nil }
        do {
            let approved = try await client.approveRequest(id: request.id, qualityProfileId: profileId, seasons: seasons)
            if request.type != "book" {
                model.liveSearch.announceApproved(approved, title: request.title, isShow: request.type == "show")
            }
            await load()
        } catch APIError.unauthorized {
            adminNote = String(localized: "Admin only.")
        } catch let error where Self.isWithdrawn(error) {
            await noteWithdrawn()
        } catch {
            adminNote = String(localized: "Couldn't approve that request.")
        }
    }

    private func deny(request: MediaRequest) async {
        guard let client = model.api() else { return }
        busyRequestId = request.id
        defer { busyRequestId = nil }
        do {
            try await client.denyRequest(id: request.id, reason: nil)
            await load()
        } catch APIError.unauthorized {
            adminNote = String(localized: "Admin only.")
        } catch let error where Self.isWithdrawn(error) {
            await noteWithdrawn()
        } catch {
            adminNote = String(localized: "Couldn't deny that request.")
        }
    }

    private func delete(request: MediaRequest) async {
        guard let client = model.api() else { return }
        adminNote = nil
        busyRequestId = request.id
        defer { busyRequestId = nil }
        do {
            try await client.deleteRequest(id: request.id)
            requests.removeAll { $0.id == request.id }
            await load()
        } catch let error where Self.isWithdrawn(error) {
            await noteWithdrawn()
        } catch {
            adminNote = String(localized: "Couldn't remove that request.")
        }
    }

    /// A 404 on a listed request means its requester withdrew it meanwhile.
    private static func isWithdrawn(_ error: Error) -> Bool {
        switch error as? APIError {
        case .server(404, _), .http(404): true
        default: false
        }
    }

    private func noteWithdrawn() async {
        adminNote = String(localized: "This request was withdrawn.")
        await load()
    }
}
