// pdftext reads a PDF with the Mac's own PDFKit, on this computer, and
// prints what is in it as JSON: its title and author, the text of each
// page, its bookmarks and a picture of the first page for a cover. Given a
// folder as well, it draws each page that has a figure on it (an image, or
// a drawing of more than a few lines) into it as page-N.jpg.
import AppKit
import Foundation
import PDFKit

struct Mark: Encodable {
    var title: String
    var page: Int
    var level: Int
}

struct Out: Encodable {
    var title = ""
    var author = ""
    var subjects: [String] = []
    var locked = false
    var pages: [String] = []
    var outline: [Mark] = []
    var cover = ""
    var pictured: [Int] = []
}

// What a page draws besides its text.
final class Marks {
    var images = 0
    var paths = 0
}

func countMarks(_ page: CGPDFPage) -> Marks {
    let marks = Marks()
    guard let table = CGPDFOperatorTableCreate() else { return marks }
    let paint: CGPDFOperatorCallback = { _, info in
        Unmanaged<Marks>.fromOpaque(info!).takeUnretainedValue().paths += 1
    }
    for op in ["f", "F", "f*", "S", "s", "B", "B*", "b", "b*", "sh"] {
        CGPDFOperatorTableSetCallback(table, op, paint)
    }
    CGPDFOperatorTableSetCallback(table, "Do") { scanner, info in
        var name: UnsafePointer<CChar>?
        guard CGPDFScannerPopName(scanner, &name), let name else { return }
        let stream = CGPDFScannerGetContentStream(scanner)
        guard let obj = CGPDFContentStreamGetResource(stream, "XObject", name) else { return }
        var xstream: CGPDFStreamRef?
        guard CGPDFObjectGetValue(obj, .stream, &xstream), let xstream, let dict = CGPDFStreamGetDictionary(xstream) else { return }
        var subtype: UnsafePointer<CChar>?
        guard CGPDFDictionaryGetName(dict, "Subtype", &subtype), let subtype else { return }
        let marks = Unmanaged<Marks>.fromOpaque(info!).takeUnretainedValue()
        if String(cString: subtype) == "Image" {
            var w: CGPDFInteger = 0, h: CGPDFInteger = 0
            CGPDFDictionaryGetInteger(dict, "Width", &w)
            CGPDFDictionaryGetInteger(dict, "Height", &h)
            // Small images are bullets, rules and ornaments.
            if w >= 64 && h >= 64 {
                marks.images += 1
            }
        } else {
            marks.paths += 2
        }
    }
    let content = CGPDFContentStreamCreateWithPage(page)
    let scanner = CGPDFScannerCreate(content, table, Unmanaged.passUnretained(marks).toOpaque())
    CGPDFScannerScan(scanner)
    CGPDFScannerRelease(scanner)
    CGPDFContentStreamRelease(content)
    CGPDFOperatorTableRelease(table)
    return marks
}

func jpeg(_ img: NSImage, _ quality: Double) -> Data? {
    guard let tiff = img.tiffRepresentation, let rep = NSBitmapImageRep(data: tiff) else { return nil }
    return rep.representation(using: .jpeg, properties: [.compressionFactor: quality])
}

func emit(_ out: Out) {
    FileHandle.standardOutput.write(try! JSONEncoder().encode(out))
}

let pictureDir = CommandLine.arguments.count == 3 ? CommandLine.arguments[2] : ""
guard CommandLine.arguments.count >= 2, let doc = PDFDocument(url: URL(fileURLWithPath: CommandLine.arguments[1])) else {
    FileHandle.standardError.write("not a PDF\n".data(using: .utf8)!)
    exit(2)
}
var out = Out()
if doc.isLocked {
    out.locked = true
    emit(out)
    exit(0)
}
let attrs = doc.documentAttributes ?? [:]
out.title = (attrs[PDFDocumentAttribute.titleAttribute] as? String) ?? ""
out.author = (attrs[PDFDocumentAttribute.authorAttribute] as? String) ?? ""
if let s = attrs[PDFDocumentAttribute.subjectAttribute] as? String, !s.isEmpty {
    out.subjects.append(s)
}
if let k = attrs[PDFDocumentAttribute.keywordsAttribute] as? [String] {
    out.subjects += k
} else if let k = attrs[PDFDocumentAttribute.keywordsAttribute] as? String {
    out.subjects += k.split(whereSeparator: { $0 == "," || $0 == ";" }).map { $0.trimmingCharacters(in: .whitespaces) }
}
for i in 0..<doc.pageCount {
    guard let page = doc.page(at: i) else {
        out.pages.append("")
        continue
    }
    out.pages.append(page.string ?? "")
    if pictureDir.isEmpty || i == 0 {
        continue
    }
    if let ref = page.pageRef {
        let marks = countMarks(ref)
        if marks.images > 0 || marks.paths >= 6 {
            let box = page.bounds(for: .mediaBox)
            let w = 1100.0
            let img = page.thumbnail(of: NSSize(width: w, height: w * box.height / max(box.width, 1)), for: .mediaBox)
            if let data = jpeg(img, 0.8) {
                let file = URL(fileURLWithPath: pictureDir).appendingPathComponent("page-\(i + 1).jpg")
                if (try? data.write(to: file)) != nil {
                    out.pictured.append(i + 1)
                }
            }
        }
    }
}
func walk(_ node: PDFOutline, _ level: Int) {
    for i in 0..<node.numberOfChildren {
        guard let child = node.child(at: i) else { continue }
        if let page = child.destination?.page {
            out.outline.append(Mark(title: child.label ?? "", page: doc.index(for: page), level: level))
        }
        if level < 3 {
            walk(child, level + 1)
        }
    }
}
if let root = doc.outlineRoot {
    walk(root, 1)
}
if let first = doc.page(at: 0) {
    if let jpg = jpeg(first.thumbnail(of: NSSize(width: 600, height: 800), for: .mediaBox), 0.85) {
        out.cover = jpg.base64EncodedString()
    }
}
emit(out)
