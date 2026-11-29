"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, Check } from "lucide-react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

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

/** Labels the page's copy quotes, one owner each. */
export const CAMERA_CAPTURE_LABEL = "Capture page";
export const CAMERA_DONE_LABEL = "Done";
export const CAMERA_FALLBACK_LABEL = "Choose photos instead";

/** What the fallback note says, by why the camera could not open. */
export function cameraProblem(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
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
 * page; `onClose` closes the view (its tracks are stopped here).
 */
export function ScanCamera({
  stream,
  onFiles,
  onClose,
}: {
  stream: MediaStream;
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
            if (ready) void capture();
          }}
          aria-disabled={!ready || undefined}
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
