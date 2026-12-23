/** Under Run while the worker is still proving what it offers. */
export default function WorkerProvingNote() {
  return (
    <p role="status" className="text-muted text-sm leading-relaxed">
      Our server has just restarted. You can use this tool now; some of its
      options may appear in a few minutes.
    </p>
  );
}
