// Výchozí aplikace pro PDF, vypíše true, když je jí zadaná aplikace, jinak false.
//   get <aplikace>
//   set <aplikace>   předtím ji nastaví; systém se zeptá uživatele a program čeká na odpověď
// Samostatný program, protože svolení v Klíčence platí jen pro nezměněný certstore.
import AppKit
import UniformTypeIdentifiers

let args = CommandLine.arguments
guard args.count == 3, ["get", "set"].contains(args[1]) else {
    FileHandle.standardError.write(Data("Použití: defaultapp get | set <aplikace>\n".utf8))
    exit(1)
}
let app = URL(fileURLWithPath: args[2])
let workspace = NSWorkspace.shared

if args[1] == "set" {
    let error = await withCheckedContinuation { done in
        workspace.setDefaultApplication(at: app, toOpen: .pdf) { done.resume(returning: $0) }
    }
    // Chybou může být i odmítnutí uživatelem, proto rozhoduje až výsledný stav.
    if let error { FileHandle.standardError.write(Data("\(error)\n".utf8)) }
}
let id = { (url: URL?) in url.flatMap { Bundle(url: $0)?.bundleIdentifier } }
let current = id(workspace.urlForApplication(toOpen: .pdf))
print(current != nil && current == id(app))
