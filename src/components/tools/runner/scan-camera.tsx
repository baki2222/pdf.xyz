"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, Check } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { CAMERA_CAPTURE_LABEL, CAMERA_DONE_LABEL } from "./scan-camera-copy";

/**
 * Scan to PDF's webcam (audit scan-to-pdf#2, 2026-11-29). On a computer, the
 * "Take photo" button used to open the file picker, because the camera was a
 * file input (`capture` only means something on a phone). Now, where the
 * pointer is a mouse and the browser can stream a camera, the button opens a
 * live view here: each "Capture page" press saves the frame as a JPEG photo,
 * which joins the Pages list exactly as a picked photo does — so it is
 * cleaned up and laid out the same way, in this browser, and nothing is
 * uploaded.
 *
 * WHEN IT FALLS BACK. No camera, a refused permission, or a browser without
 * `getUserMedia`: the view closes and a plain note says why, with a button
 * that opens the file picker (a picker cannot be opened for the reader once
 * the permission prompt has used up their click). A phone keeps the file
 * input, which opens its own camera app.
 *
 * The stream asks for video only, and every track is stopped when the view
 * closes, so the camera light goes off. The scan page alone may ask for the
 * camera (`next.config.mjs` Permissions-Policy, held by
 * `src/deploy/camera-permission.test.ts`).
 */

// The labels live in a module WITHOUT "use client" (`./scan-camera-copy`),
// because the server-rendered tool page quotes them.

/**
 * Is the camera turned off for this document by its Permissions-Policy?
 * Then the browser refuses with NotAllowedError without asking, and the
 * reader's site settings cannot change it. The policy is fixed when the
 * document loads, so a page reached by an in-site link keeps the policy of
 * the page the visit started on (review of lane w1, 2026-11-29: the scan page
 * alone sent camera=(self), and a visit that began on the home page could
 * never open the webcam). The site now allows the camera on every page;
 * this is the honest message if a document still says no.
 */
type PolicyReader = { allowsFeature(feature: string): boolean };
export function cameraBlockedByPolicy(doc: Document = document): boolean {
  const withPolicy = doc as Document & {
    permissionsPolicy?: PolicyReader;
    featurePolicy?: PolicyReader;
  };
  const policy = withPolicy.permissionsPolicy ?? withPolicy.featurePolicy;
  try {
    return policy ? !policy.allowsFeature("camera") : false;
  } catch {
    return false;
  }
}

/** What the fallback note says, by why the camera could not open. */
export function cameraProblem(error: unknown, blocked = false): string {
  const name = error instanceof DOMException ? error.name : "";
  if (blocked)
    return "This page could not use the camera. Reload the page and press Take photo again, or choose photos instead.";
  if (name === "NotAllowedError" || name === "SecurityError")
    return "The camera was not allowed, so it could not open. You can choose photos instead, or allow the camera in your browser's site settings and press Take photo again.";
  if (name === "NotFoundError" || name === "OverconstrainedError")
    return "No camera was found on this device. You can choose photos instead.";
  if (name === "NotReadableError")
    return "The camera is in use by another app, so it could not open. Close that app and press Take photo again, or choose photos instead.";
  return "This browser could not open the camera. You can choose photos instead.";
}

/**
 * Should "Take photo" open the live view? A mouse-driven device with a
 * camera API. A touch phone or tablet keeps its file input, whose `capture`
 * opens the device's own camera app, the better tool there.
 */
export function wantsLiveCamera(): boolean {
  if (typeof window === "undefined") return false;
  const fine = window.matchMedia?.("(pointer: fine)").matches ?? false;
  return fine && typeof navigator.mediaDevices?.getUserMedia === "function";
}

/** The current video frame as a JPEG file, or null when there is no frame. */
async function captureFrame(
  video: HTMLVideoElement,
  n: number,
): Promise<File | null> {
  const { videoWidth: w, videoHeight: h } = video;
  if (!w || !h) return null;
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.drawImage(video, 0, 0, w, h);
  const blob = await new Promise<Blob | null>((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.92),
  );
  if (!blob) return null;
  return new File([blob], `camera-page-${n}.jpg`, {
    type: "image/jpeg",
    lastModified: Date.now(),
  });
}

/**
 * The live view: open while `stream` is live. `onFiles` gets each captured
 * page; `onClose` closes the view (its tracks are stopped here). While
 * `disabled` (Create PDF is running) Capture page is held: the run has
 * already read the pages, so a page captured then would be left out of the
 * PDF (review of lane w1, finding 11).
 */
export function ScanCamera({
  stream,
  disabled = false,
  onFiles,
  onClose,
}: {
  stream: MediaStream;
  disabled?: boolean;
  onFiles: (files: File[]) => void;
  onClose: () => void;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [captured, setCaptured] = useState(0);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const video = videoRef.current;
    if (video) {
      video.srcObject = stream;
      void video.play().catch(() => {});
    }
    return () => {
      for (const track of stream.getTracks()) track.stop();
    };
  }, [stream]);

  const capture = async () => {
    const video = videoRef.current;
    if (!video) return;
    const file = await captureFrame(video, captured + 1);
    if (!file) return;
    setCaptured((n) => n + 1);
    onFiles([file]);
  };

  return (
    <div
      role="group"
      aria-label="Camera"
      data-scan-live=""
      className="border-line bg-wash rounded-panel flex flex-col gap-3 border p-3"
    >
      <video
        ref={videoRef}
        muted
        playsInline
        aria-label="Live camera view"
        onLoadedData={() => setReady(true)}
        className="bg-canvas rounded-tag max-h-full max-w-full object-contain"
      />
      <p className="text-muted text-xs" aria-live="polite">
        {captured === 0
          ? "Hold the page flat in front of the camera, filling the view, then press Capture page."
          : `${captured} page${captured === 1 ? "" : "s"} captured. Turn to the next page and press Capture page again, or press Done.`}
      </p>
      <div className="flex flex-wrap gap-3">
        <button
          type="button"
          onClick={() => {
            if (ready && !disabled) void capture();
          }}
          aria-disabled={!ready || disabled || undefined}
          className={cn(buttonVariants({ variant: "primary", size: "lg" }))}
        >
          <Camera className="size-4" aria-hidden />
          {CAMERA_CAPTURE_LABEL}
        </button>
        <button
          type="button"
          onClick={onClose}
          className={buttonVariants({ variant: "secondary", size: "lg" })}
        >
          <Check className="size-4" aria-hidden />
          {CAMERA_DONE_LABEL}
        </button>
      </div>
    </div>
  );
}
