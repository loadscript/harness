// Attachment preview dialog (R10/R11).
//
// Clicking an inline transcript attachment chip opens ONE reusable modal
// (ui/dialog.ts). This module builds that content from a recorded
// `HarnessAttachment`; it never renders the base64 payload and never creates a
// scriptable media source.
//
// SAFE SOURCES
// ------------
//   - Images: `attachmentThumbnailUrl` only (ui/attachments.ts). It accepts the
//     raster MIME allow-list and canonical base64, so SVG/HTML (scriptable) and
//     malformed data never become an <img> source.
//   - Everything else: metadata only (kind, name, MIME, decoded size) plus an
//     optional download through a Blob. The payload stays out of the DOM text.
//   - The download path is best-effort: a runtime without Blob/atob/object URLs
//     gets a disabled control with a short explanation instead of an error.
//
// ASYNC/CLOSE
// -----------
// Building one recorded attachment preview is synchronous (the bytes travel with
// the record). Tool-result images additionally resolve their bytes from a thread
// transcript through `createSectionImageController`; its generation/ticket guards
// drop stale reads and never reopen a closed dialog. The download revokes its
// object URL on the next tick, and the dialog owns the DOM on close.
//
// FOCUS
// -----
// No focus destination is forced. ui/dialog.ts captures the chip that was focused
// at open time and restores it on close; it never falls back to the composer.
//
// Cross-references:
//   - chip builder: ./attachments.ts (`attachmentInlineChipElement`)
//   - modal shell: ./dialog.ts (styles: ./dialog.css, imported by styles.css)
//   - attachment type/validation: ../../types, ../../shared/attachments
//   - section image selection/resolution: `latestSectionImage`, `resolveToolImageAttachment`
//   - styles: src/frontend/styles.css (`.preview-*`, `.context-bar-image-button`)

import type { HarnessAttachment, ToolMediaDescriptor } from '../../types';
import type { DisplayStep, TurnSection } from '../../shared/turn-display';
import type { ThreadTranscriptPayload } from '../view-model';
import { ICON_IMAGE } from '@rightless/icons';
import { attachmentKindText, attachmentThumbnailUrl } from './attachments';
import { openDialog } from './dialog';
import type { DialogHandle } from './dialog';

export type AttachmentPreviewOptions = {
    // Explicit focus destination for ui/dialog.ts. Undefined keeps the dialog's
    // default (restore whatever was focused at open time).
    returnFocus?: HTMLElement | null;
};// Human-readable size, in the units the attachment limits use. Integer KiB/MiB
// keeps the metadata stable across browsers.
const formatBytes = (bytes: number): string => {
    if (!Number.isFinite(bytes) || bytes < 1) return '0 B';
    if (bytes < 1024) return `${Math.trunc(bytes)} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KiB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
};

// Decode canonical base64 to bytes for a Blob. Validation already happened in
// shared/attachments.ts; this is only a transport convenience, so a runtime
// without `atob` simply cannot offer the download.
const bytesOfBase64 = (data: string): Uint8Array | undefined => {
    if (typeof atob !== 'function') return undefined;

    try {
        const binary = atob(data);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        return bytes;
    } catch {
        return undefined;
    }
};

// True when this runtime can hand a Blob to the user as a download. A file with
// no representable bytes keeps its metadata and loses only the button.
const canDownload = (attachment: HarnessAttachment): boolean =>
    typeof Blob === 'function' &&
    typeof URL !== 'undefined' &&
    typeof URL.createObjectURL === 'function' &&
    bytesOfBase64(attachment.data) !== undefined;

// Start the download and release the object URL on the next tick. The anchor is
// never inserted into the document; `download` names the file exactly as the
// attachment record did (plain name, already validated).
const downloadAttachment = (attachment: HarnessAttachment): void => {
    const bytes = bytesOfBase64(attachment.data);
    if (bytes === undefined) return;

    // Copy the exact view into a plain ArrayBuffer: BlobPart rejects the shared
    // ArrayBufferLike type, and this also detaches the Blob from any later reuse.
    const payload = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(payload).set(bytes);

    const url = URL.createObjectURL(new Blob([payload], { type: attachment.mime }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = attachment.name;
    anchor.rel = 'noopener';
    anchor.click();

    // Revoking synchronously can abort the download in some browsers; one tick is
    // enough for the click to be consumed and keeps the URL from leaking.
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
};

// Metadata list. Defined as <dl> so assistive technology reads label/value pairs;
// every value is textContent.
const metadataList = (attachment: HarnessAttachment): HTMLElement => {
    const list = document.createElement('dl');
    list.className = 'preview-meta preview-facts';

    const row = (label: string, value: string): void => {
        const term = document.createElement('dt');
        term.textContent = label;
        const detail = document.createElement('dd');
        detail.textContent = value;
        list.append(term, detail);
    };

    row('File', attachment.name);
    row('Kind', attachmentKindText(attachment.kind));
    row('MIME', attachment.mime);
    row('Size', formatBytes(attachment.size));
    return list;
};

// One action button. Real button, keyboard-activatable, labelled by its text.
const downloadButton = (attachment: HarnessAttachment): HTMLButtonElement | undefined => {
    if (!canDownload(attachment)) return undefined;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'preview-download';
    button.textContent = 'Download';
    button.setAttribute('aria-label', `Download ${attachment.name}`);
    button.addEventListener('click', () => downloadAttachment(attachment));
    return button;
};

// Build the dialog content. The image branch renders a fitted full preview; every
// other kind exposes safe metadata (and a download where supported) rather than
// activating a PDF/audio/video viewer with an untrusted data URL.
export const attachmentPreviewContent = (attachment: HarnessAttachment): HTMLElement => {
    const host = document.createElement('div');
    host.className = 'preview preview-attachment';
    host.dataset.kind = attachment.kind;

    const image = attachmentThumbnailUrl(attachment);
    if (image !== undefined) {
        const figure = document.createElement('figure');
        figure.className = 'preview-image';
        const img = document.createElement('img');
        img.alt = attachment.name;
        img.src = image;
        // No referrer/tracking channel; the record is local data already.
        img.referrerPolicy = 'no-referrer';
        figure.append(img, metadataList(attachment));
        host.append(figure);
    } else {
        host.append(metadataList(attachment));
        // Explicit note for an image kind that cannot be shown safely (e.g. a MIME
        // that is not on the raster allow-list). No broken <img> is left behind.
        if (attachment.kind === 'image') {
            const note = document.createElement('p');
            note.className = 'preview-note';
            note.textContent = 'This image type is not previewed inline for safety.';
            host.append(note);
        }
    }

    const download = downloadButton(attachment);
    if (download !== undefined) {
        const actions = document.createElement('div');
        actions.className = 'preview-actions';
        actions.append(download);
        host.append(actions);
    } else {
        const note = document.createElement('p');
        note.className = 'preview-note';
        note.textContent = 'This browser cannot offer a download for this attachment.';
        host.append(note);
    }

    return host;
};

// Open the attachment preview. `title` is the plain filename (textContent inside
// ui/dialog.ts), never the marker/payload.
export const openAttachmentDialog = (
    attachment: HarnessAttachment,
    options: AttachmentPreviewOptions = {}
): DialogHandle =>
    openDialog({
        title: attachment.name,
        content: attachmentPreviewContent(attachment),
        ...(options.returnFocus === undefined ? {} : { returnFocus: options.returnFocus })
    });

// ---------------------------------------------------------------------------
// Tool-result images (compact display steps -> transcript attachments)
// ---------------------------------------------------------------------------
//
// The compact display tree carries media DESCRIPTORS, while the bytes live on the
// tool messages in a thread transcript. This section keeps that join in one place:
// latest-step selection never uses array position or a bare `shot-N` id, and the
// attachment match is scoped by the call identity before metadata is considered.

export type SectionImageCandidate = {
    step: DisplayStep;
    media: ToolMediaDescriptor;
    mediaIndex: number;
};

// Event ids are decimal event indices, not display ordinals. Invalid/legacy values
// stay absent rather than becoming NaN and accidentally winning a comparison.
const eventIndexOf = (value: string | undefined): number | undefined => {
    if (value === undefined || !/^\d+$/.test(value)) return undefined;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : undefined;
};

const timestampOf = (value: number | undefined): number | undefined =>
    typeof value === 'number' && Number.isFinite(value) ? value : undefined;

// The last IMAGE in a step is the screenshot surface. Other media kinds do not
// displace it, and their positions still matter when the transcript index is used
// to corroborate an attachment below.
export const imageIndexInStep = (step: DisplayStep): number | undefined => {
    if (!Array.isArray(step.media)) return undefined;
    for (let index = step.media.length - 1; index >= 0; index -= 1) {
        if (step.media[index]?.kind === 'image') return index;
    }
    return undefined;
};

type SettlementOrder = {
    event?: number;
    at?: number;
    opening?: number;
};

// `resultStepId` is the authoritative settlement event. A result-only legacy step
// opens on its result, so its own id is the settlement event in that case. The
// remaining fields are documented fallbacks for older producers, never a sort by
// the node array or by attachment names such as `shot-1`/`shot-10`.
const settlementOrderOf = (step: DisplayStep): SettlementOrder => {
    const resultEvent = eventIndexOf(step.detail?.resultStepId);
    const opening = eventIndexOf(step.detail?.stepId ?? step.id);
    const resultOnly = resultEvent === undefined && step.detail?.hasResult !== true && step.state !== 'running';

    return {
        ...(resultEvent === undefined && !resultOnly ? {} : { event: resultEvent ?? opening }),
        ...(timestampOf(step.endedAt) === undefined ? {} : { at: timestampOf(step.endedAt) }),
        ...(opening === undefined ? {} : { opening })
    };
};

const compareSettlement = (left: SettlementOrder, right: SettlementOrder): number => {
    // Exact result-event identity wins whenever both steps have it.
    if (left.event !== undefined && right.event !== undefined && left.event !== right.event)
        return left.event > right.event ? 1 : -1;

    // Legacy steps may only have a settlement timestamp. Use it before the opening
    // event fallback, and prefer the more precise event identity when the other
    // side has no timestamp to compare.
    if (left.at !== undefined && right.at !== undefined && left.at !== right.at) return left.at > right.at ? 1 : -1;
    if (left.event !== undefined && right.event === undefined) return 1;
    if (left.event === undefined && right.event !== undefined) return -1;
    if (left.at !== undefined && right.at === undefined) return 1;
    if (left.at === undefined && right.at !== undefined) return -1;

    // The opening event is only a final legacy tie-breaker; it is never the primary
    // ordering signal for concurrent calls with distinct result events.
    if (left.opening !== undefined && right.opening !== undefined && left.opening !== right.opening)
        return left.opening > right.opening ? 1 : -1;

    return 0;
};

// Select the newest image-bearing STEP in one section, then the last image inside
// that step. A step that has media but whose bytes are not settled yet is not a
// screenshot result; a newer image descriptor still wins even when its bytes are
// unavailable, rather than silently falling back to an older screenshot.
export const latestSectionImage = (section: TurnSection | undefined): SectionImageCandidate | undefined => {
    if (section === undefined || !Array.isArray(section.nodes)) return undefined;

    let latest: (SectionImageCandidate & { order: SettlementOrder }) | undefined;

    for (const node of section.nodes) {
        if (node.kind !== 'tool' || !Array.isArray(node.media)) continue;
        const settled = node.state !== 'running' || node.detail?.hasResult === true || node.detail?.resultStepId !== undefined;
        if (!settled) continue;

        const mediaIndex = imageIndexInStep(node);
        if (mediaIndex === undefined) continue;

        const media = node.media[mediaIndex];
        if (media === undefined) continue;

        const order = settlementOrderOf(node);
        if (latest === undefined || compareSettlement(order, latest.order) > 0)
            latest = { step: node, media, mediaIndex, order };
    }

    return latest === undefined ? undefined : { step: latest.step, media: latest.media, mediaIndex: latest.mediaIndex };
};

// A stable, base64-free identity for change detection. It includes settlement and
// descriptor facts, so a repeated `shot-N` in a newer step cannot look unchanged.
export const sectionImageKeyOf = (candidate: SectionImageCandidate | undefined): string | undefined => {
    if (candidate === undefined) return undefined;
    const { step, media, mediaIndex } = candidate;
    return JSON.stringify([
        step.id,
        step.detail?.stepId,
        step.detail?.resultStepId,
        step.detail?.hasResult,
        step.callId,
        step.state,
        step.endedAt,
        mediaIndex,
        media.id,
        media.name,
        media.mime,
        media.size
    ]);
};

type TranscriptAttachmentCandidate = {
    attachment: HarnessAttachment;
    attachmentIndex: number;
};

const transcriptToolMessages = (transcript: ThreadTranscriptPayload | undefined): Record<string, unknown>[] => {
    if (transcript === undefined || !Array.isArray(transcript.messages)) return [];
    return transcript.messages.filter(
        (message): message is Record<string, unknown> => typeof message === 'object' && message !== null
    );
};

// Match within the tool message named by the call id first. Without a call id the
// documented name fallback is used, and an exact result preview may narrow it.
// If call id is present but no message matches, other calls with the same tool name
// are deliberately NOT considered: choosing one could show another call's image.
const transcriptCandidatesFor = (transcript: ThreadTranscriptPayload | undefined, step: DisplayStep): TranscriptAttachmentCandidate[] => {
    const messages = transcriptToolMessages(transcript);
    const hasCallId = typeof step.callId === 'string' && step.callId.length > 0;
    let scoped = messages.filter((message) => message.role === 'tool' && Array.isArray(message.attachments));

    if (hasCallId) scoped = scoped.filter((message) => message.toolCallId === step.callId);
    else scoped = scoped.filter((message) => message.name === step.name);

    if (scoped.length === 0) return [];

    // A bounded preview is only used when it is an EXACT content match; a prefix
    // match would be ambiguous for two results from the same tool.
    if (typeof step.preview === 'string' && step.preview.length > 0) {
        const exactResult = scoped.filter((message) => message.content === step.preview);
        if (exactResult.length > 0) scoped = exactResult;
    }

    const candidates: TranscriptAttachmentCandidate[] = [];
    for (const message of scoped) {
        const attachments = message.attachments as unknown[];
        for (let attachmentIndex = 0; attachmentIndex < attachments.length; attachmentIndex += 1) {
            const attachment = attachments[attachmentIndex];
            if (typeof attachment !== 'object' || attachment === null) continue;
            candidates.push({ attachment: attachment as HarnessAttachment, attachmentIndex });
        }
    }
    return candidates;
};

// Name/MIME/size corroborate the descriptor; the attachment index disambiguates
// repeated ids and repeated files. Exact id is preferred, but only among candidates
// whose facts also agree. An ambiguous match is an honest unavailable image, never
// a guess based on the first `shot-N` in the transcript.
export const toolImageAttachmentInTranscript = (
    transcript: ThreadTranscriptPayload | undefined,
    step: DisplayStep,
    mediaIndex: number
): HarnessAttachment | undefined => {
    const media = Array.isArray(step.media) ? step.media[mediaIndex] : undefined;
    if (media?.kind !== 'image') return undefined;

    const candidates = transcriptCandidatesFor(transcript, step).filter(({ attachment }) => {
        return (
            attachment.kind === 'image' &&
            attachment.name === media.name &&
            attachment.mime === media.mime &&
            attachment.size === media.size
        );
    });
    if (candidates.length === 0) return undefined;

    const exactId = candidates.filter(({ attachment }) => attachment.id === media.id);
    if (exactId.length === 1) return exactId[0]?.attachment;
    if (exactId.length > 1) {
        const indexed = exactId.filter(({ attachmentIndex }) => attachmentIndex === mediaIndex);
        return indexed.length === 1 ? indexed[0]?.attachment : undefined;
    }

    const indexed = candidates.filter(({ attachmentIndex }) => attachmentIndex === mediaIndex);
    if (indexed.length === 1) return indexed[0]?.attachment;
    if (indexed.length > 1) return undefined;

    // With no id/index corroboration, one fact match is still unambiguous. More
    // than one possible byte payload is not safe to present as the requested image.
    return candidates.length === 1 ? candidates[0]?.attachment : undefined;
};

export type ToolImageResolutionInput = {
    step: DisplayStep;
    mediaIndex: number;
    transcript?: ThreadTranscriptPayload;
    load?: (refresh: boolean) => Promise<ThreadTranscriptPayload | undefined>;
    // A transcript update already in the board cache is fresh evidence. The latest
    // dialog uses false on that path to avoid a read/refresh/read loop; an explicit
    // click or a newly selected step uses true to refresh a stale cached document.
    refreshOnMiss?: boolean;
    // A newly selected step can have the same descriptor facts as the cached one;
    // force a read even when those facts match so old bytes cannot win.
    forceRefresh?: boolean;
};

export const resolveToolImageAttachment = async (input: ToolImageResolutionInput): Promise<HarnessAttachment | undefined> => {
    const direct = toolImageAttachmentInTranscript(input.transcript, input.step, input.mediaIndex);
    if (!input.forceRefresh && direct !== undefined) return direct;
    if (input.load === undefined) return input.forceRefresh ? direct : undefined;
    if (input.transcript !== undefined && input.refreshOnMiss === false && !input.forceRefresh) return undefined;

    const refreshed = await input.load(input.transcript !== undefined || input.forceRefresh === true);
    return toolImageAttachmentInTranscript(refreshed, input.step, input.mediaIndex);
};

// The inspector's image body is intentionally smaller than the attachment dialog:
// it keeps the RESULT pane compact while exposing the same safe raster source.
export const toolImagePreviewContent = (
    attachment: HarnessAttachment,
    options: { emptyResult?: boolean } = {}
): HTMLElement => {
    const source = attachmentThumbnailUrl(attachment);
    const host = source === undefined ? document.createElement('div') : imagePreviewContent(source, attachment.name);
    host.classList.add('preview-tool-image');

    if (source === undefined) {
        host.className = 'preview preview-tool-image';
        const note = document.createElement('p');
        note.className = 'preview-note';
        note.textContent = 'This image type is not previewed inline for safety.';
        host.append(note);
    }

    if (options.emptyResult === true) {
        const empty = document.createElement('p');
        empty.className = 'preview-empty-result';
        empty.textContent = source === undefined ? 'empty text result · image unavailable' : 'empty text result · image attached';
        host.append(empty);
    }

    return host;
};

// ---------------------------------------------------------------------------
// Markdown images (transcript `![alt](src)`)
// ---------------------------------------------------------------------------
//
// Clicking an image in the transcript opens the same modal instead of navigating.
// The source was already sanitized by markdown.ts; this module re-checks it anyway
// before putting it in a dialog, so a caller that builds DOM by hand cannot turn
// `javascript:` or `data:image/svg+xml` into an active preview.

// Safe image sources: http(s), same-origin/relative paths, and base64 raster data
// URLs. SVG/HTML data URLs and every non-http scheme are refused.
export const safeImageSource = (raw: string): string | undefined => {
    const value = raw.trim();
    if (value.length === 0) return undefined;
    if (/[\u0000-\u001f\u007f]/.test(value)) return undefined;

    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(value)) {
        if (/^https?:/i.test(value)) return value;
        if (/^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/=]+$/i.test(value)) return value;
        return undefined;
    }

    // Protocol-relative is still an image load, never script; relative paths are
    // resolved by the browser against the page URL.
    return value;
};

export type ImagePreviewOptions = {
    alt?: string;
    returnFocus?: HTMLElement | null;
};

// Content for a full image preview. The image is a CLONE in the caller, so the
// dialog never steals the transcript's node; this builder makes its own element.
export const imagePreviewContent = (source: string, alt = ''): HTMLElement => {
    const host = document.createElement('div');
    host.className = 'preview preview-image-only';

    const safe = safeImageSource(source);
    if (safe === undefined) {
        const error = document.createElement('div');
        error.className = 'preview-error';
        error.textContent = 'This image source is not safe to preview.';
        host.append(error);
        return host;
    }

    const figure = document.createElement('figure');
    figure.className = 'preview-image';
    const img = document.createElement('img');
    img.src = safe;
    img.alt = alt;
    img.referrerPolicy = 'no-referrer';
    figure.append(img);
    host.append(figure);
    return host;
};

// Open a transcript image in the shared dialog. The title is the alt text, or a
// neutral word when the image is decorative.
export const openImageDialog = (source: string, options: ImagePreviewOptions = {}): DialogHandle =>
    openDialog({
        title: (options.alt ?? '').trim().length > 0 ? (options.alt ?? '').trim() : 'Image',
        content: imagePreviewContent(source, options.alt ?? ''),
        ...(options.returnFocus === undefined ? {} : { returnFocus: options.returnFocus })
    });

// ---------------------------------------------------------------------------
// Per-section latest-image control
// ---------------------------------------------------------------------------

export type SectionImageTranscriptLoader = (input: {
    threadId: string;
    refresh: boolean;
}) => Promise<ThreadTranscriptPayload | undefined>;

export type SectionImageControllerOptions = {
    cachedTranscript: (threadId: string) => ThreadTranscriptPayload | undefined;
    loadTranscript: SectionImageTranscriptLoader;
    /** Replace the segment detail before opening this section's image modal. */
    onOpen?: () => void;
};

export type SectionImageController = {
    // Attach/detach the button with the context bar's lifetime. The button is only
    // inserted while an image descriptor exists, leaving image-free bars unchanged.
    attach: (bar: HTMLElement) => void;
    detach: () => void;
    sync: (section: TurnSection | undefined, threadId: string | undefined) => void;
    refreshThread: (threadId: string) => void;
    cachedImage: (step: DisplayStep, mediaIndex: number) => HarnessAttachment | undefined;
    resolve: (step: DisplayStep, mediaIndex: number, forceRefresh?: boolean) => Promise<HarnessAttachment | undefined>;
    close: () => void;
    invalidate: () => void;
    destroy: () => void;
};

// Section and agent identity make repeated timeline controls distinguishable to
// assistive technology. The visible icon and its placement stay unchanged.
const sectionImageContextOf = (section: TurnSection | undefined): string | undefined => {
    if (section === undefined) return undefined;

    const agent = section.agentLabel?.trim() || section.agent?.trim();
    const id = section.id?.trim();
    const parts = [agent, id].filter((value): value is string => value !== undefined && value.length > 0);
    return parts.length === 0 ? undefined : parts.join(' · ');
};

const sectionImageStatusContent = (
    media: ToolMediaDescriptor,
    status: 'loading' | 'unavailable'
): HTMLElement => {
    const host = document.createElement('div');
    host.className = 'preview preview-image-only preview-section-image';
    host.dataset.imageStatus = status;

    const note = document.createElement('p');
    note.className = 'preview-note';
    note.textContent =
        status === 'loading' ? `Loading latest image ${media.name}…` : `Latest image ${media.name} is unavailable in this transcript.`;
    host.append(note);
    return host;
};

// One controller owns one section's image button and, at most, one modal. Resolution
// tickets are independent from the dialog handle: a newer step/transcript supersedes
// the request, and closing the modal invalidates it so a late answer cannot reopen it.
export const createSectionImageController = (options: SectionImageControllerOptions): SectionImageController => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'context-bar-image-button';
    button.setAttribute('aria-haspopup', 'dialog');
    button.setAttribute('aria-label', 'Open latest image');
    button.title = 'Open latest image';

    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('focusable', 'false');
    icon.innerHTML = ICON_IMAGE;
    button.append(icon);

    let barElement: HTMLElement | undefined;
    let threadId: string | undefined;
    let candidate: SectionImageCandidate | undefined;
    let candidateKey: string | undefined;
    let sectionContext: string | undefined;
    let attachment: HarnessAttachment | undefined;
    let ticket = 0;
    let destroyed = false;
    let dialog: DialogHandle | undefined;
    let dialogOpen = false;

    const closeDialog = (): void => {
        const current = dialog;
        dialog = undefined;
        dialogOpen = false;
        ticket += 1;
        current?.close();
    };

    const paintButton = (): void => {
        if (destroyed || barElement === undefined || candidate === undefined) {
            button.remove();
            return;
        }

        // Appending after the context bar's caption puts the control below the
        // timeline and beside the existing "N segments" figures line.
        if (button.parentElement !== barElement) barElement.append(button);
        button.hidden = false;
        button.dataset.imageStep = candidate.step.id;
        button.dataset.imageMedia = candidate.media.id;
        const context = sectionContext === undefined ? '' : ` for ${sectionContext}`;
        button.setAttribute('aria-label', `Open latest image${context}`);
        button.title = `Open latest image${context}: ${candidate.media.name}`;
    };

    const paintDialog = (): void => {
        if (!dialogOpen || dialog === undefined) return;
        if (candidate === undefined) {
            closeDialog();
            return;
        }

        const content = attachment === undefined
            ? sectionImageStatusContent(candidate.media, button.dataset.imageState === 'loading' ? 'loading' : 'unavailable')
            : attachmentPreviewContent(attachment);

        dialog.update({ title: candidate.media.name, content });
        // Replacing a download button can remove the focused node. Keep the modal's
        // focus trap useful without stealing focus from a surviving header control.
        if (!dialog.element.contains(document.activeElement)) dialog.element.focus({ preventScroll: true });
    };

    const setImageState = (state: 'loading' | 'ready' | 'unavailable' | 'pending'): void => {
        button.dataset.imageState = state;
        if (dialogOpen) paintDialog();
    };

    const resolveCurrent = (refreshOnMiss: boolean, forceRefresh = false): void => {
        const currentCandidate = candidate;
        const currentThread = threadId;
        const currentKey = candidateKey;
        if (currentCandidate === undefined || currentThread === undefined || currentKey === undefined) {
            setImageState('unavailable');
            return;
        }

        const request = ++ticket;
        const cached = options.cachedTranscript(currentThread);
        const direct = toolImageAttachmentInTranscript(cached, currentCandidate.step, currentCandidate.mediaIndex);
        if (!forceRefresh && direct !== undefined) {
            attachment = direct;
            setImageState('ready');
            return;
        }

        // A transcript just delivered by the loader is already fresh. Painting its
        // miss avoids another refresh triggered by onResolved for the same document.
        if (cached !== undefined && !refreshOnMiss && !forceRefresh) {
            attachment = undefined;
            setImageState('unavailable');
            return;
        }

        attachment = undefined;
        setImageState('loading');

        void (async () => {
            try {
                const payload = await options.loadTranscript({
                    threadId: currentThread,
                    refresh: cached !== undefined || forceRefresh
                });
                if (destroyed || request !== ticket || currentKey !== candidateKey || currentThread !== threadId) return;

                const resolved = toolImageAttachmentInTranscript(payload, currentCandidate.step, currentCandidate.mediaIndex);
                attachment = resolved;
                setImageState(resolved === undefined ? 'unavailable' : 'ready');
            } catch {
                if (destroyed || request !== ticket || currentKey !== candidateKey || currentThread !== threadId) return;
                attachment = undefined;
                setImageState('unavailable');
            }
        })();
    };

    const openLatest = (event: MouseEvent): void => {
        // The bar owns pointer/keyboard activation for its segments. The image
        // control is a sibling of that track, so keep its activation from also
        // opening a segment in canvas mode.
        event.stopPropagation();
        if (candidate === undefined) return;
        if (dialogOpen) {
            void resolveCurrent(true);
            return;
        }

        options.onOpen?.();
        dialogOpen = true;
        attachment = undefined;
        button.dataset.imageState = 'loading';
        const handle = openDialog({
            title: candidate.media.name,
            content: sectionImageStatusContent(candidate.media, 'loading'),
            returnFocus: button,
            onClose: () => {
                dialogOpen = false;
                dialog = undefined;
                ticket += 1;
            }
        });
        dialog = handle;
        void resolveCurrent(true);
    };

    const invalidate = (): void => {
        ticket += 1;
        threadId = undefined;
        candidate = undefined;
        candidateKey = undefined;
        sectionContext = undefined;
        attachment = undefined;
        button.setAttribute('aria-label', 'Open latest image');
        button.title = 'Open latest image';
        button.remove();
        closeDialog();
    };

    button.addEventListener('click', openLatest);
    button.addEventListener('keydown', (event) => event.stopPropagation());

    return {
        attach: (bar) => {
            if (destroyed) return;
            barElement = bar;
            paintButton();
        },
        detach: () => {
            barElement = undefined;
            sectionContext = undefined;
            button.remove();
            closeDialog();
        },
        sync: (nextSection, nextThreadId) => {
            if (destroyed) return;
            const nextCandidate = latestSectionImage(nextSection);
            const nextKey = sectionImageKeyOf(nextCandidate);
            const changed = nextKey !== candidateKey || nextThreadId !== threadId;

            threadId = nextThreadId;
            candidate = nextCandidate;
            candidateKey = nextKey;
            sectionContext = sectionImageContextOf(nextSection);

            if (changed) {
                ticket += 1;
                attachment = undefined;
            }
            paintButton();

            if (candidate === undefined) {
                closeDialog();
                return;
            }
            if (dialogOpen && changed) void resolveCurrent(true, true);
            else if (dialogOpen) paintDialog();
        },
        refreshThread: (updatedThreadId) => {
            if (destroyed || updatedThreadId !== threadId) return;
            ticket += 1;
            attachment = undefined;
            if (dialogOpen) void resolveCurrent(false);
            else button.dataset.imageState = 'pending';
        },
        cachedImage: (step, mediaIndex) => {
            if (threadId === undefined) return undefined;
            return toolImageAttachmentInTranscript(options.cachedTranscript(threadId), step, mediaIndex);
        },
        resolve: (step, mediaIndex, forceRefresh = false) => {
            if (threadId === undefined) return Promise.resolve(undefined);
            const currentThread = threadId;
            return resolveToolImageAttachment({
                step,
                mediaIndex,
                transcript: options.cachedTranscript(currentThread),
                load: (refresh) => options.loadTranscript({ threadId: currentThread, refresh }),
                refreshOnMiss: true,
                forceRefresh
            });
        },
        close: closeDialog,
        invalidate,
        destroy: () => {
            if (destroyed) return;
            destroyed = true;
            invalidate();
            button.removeEventListener('click', openLatest);
        }
    };
};

export type ImageLinkOptions = {
    // Called on click/Enter/Space with the image source and alt text.
    open: (source: string, alt: string) => void;
};

// Wrap each Markdown image in a real <button> (keyboard-activatable, announced as
// a dialog trigger). Images already inside a link/button are left alone, and the
// image element itself is reused so lazy loading/no-referrer attributes survive.
export const enhanceImages = (root: ParentNode, options: ImageLinkOptions): number => {
    let count = 0;

    for (const image of Array.from(root.querySelectorAll<HTMLImageElement>('img'))) {
        if (image.closest('button, a, .image-link') !== null) continue;

        const source = image.getAttribute('src') ?? '';
        if (safeImageSource(source) === undefined) continue;

        const alt = image.getAttribute('alt') ?? '';
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'image-link';
        button.setAttribute('aria-haspopup', 'dialog');
        button.setAttribute('aria-label', alt.length > 0 ? `Open image: ${alt}` : 'Open image');
        button.title = alt.length > 0 ? alt : 'Open image';
        button.addEventListener('click', () => options.open(source, alt));

        image.replaceWith(button);
        button.append(image);
        count += 1;
    }

    return count;
};
