import { CompositeBuffer, UmpWriter } from "googlevideo/ump"
import { FormatInitializationMetadata, MediaHeader, StreamProtectionStatus, UMPPartId } from "googlevideo/protos"

// Produce actual UMP parts, including servers that send initialization
// separately, without recording a user's media, URLs or network traffic.
export function ump(videoId, entries, protection) {
  const buffer = new CompositeBuffer()
  const writer = new UmpWriter(buffer)
  if (protection) writer.write(UMPPartId.STREAM_PROTECTION_STATUS,
    StreamProtectionStatus.encode({ status: protection }).finish())
  for (const [i, entry] of entries.entries()) {
    const { itag, mime, data, modified = "123", start = 0, duration = 3000, count = 1, num = 0 } = entry
    const formatId = { itag, lastModified: modified }
    if (!num) writer.write(UMPPartId.FORMAT_INITIALIZATION_METADATA, FormatInitializationMetadata.encode({
      videoId, formatId, mimeType: mime, endSegmentNum: String(count), endTimeTicks: String(duration * count),
      endTimeTimescale: "1000",
    }).finish())
    const headerId = i + 1
    writer.write(UMPPartId.MEDIA_HEADER, MediaHeader.encode({
      videoId, formatId, itag, headerId, segmentNum: num, isInitializationSegment: !num,
      startMs: String(start), durationMs: num ? String(duration) : "0", segmentLengthBytes: String(data.length),
    }).finish())
    writer.write(UMPPartId.MEDIA, Buffer.concat([Buffer.from([headerId]), data]))
    writer.write(UMPPartId.MEDIA_END, Uint8Array.of(headerId))
  }
  return Buffer.concat(buffer.chunks)
}
