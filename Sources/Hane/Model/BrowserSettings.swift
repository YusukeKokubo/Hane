import Foundation

/// アプリ全体の固定設定。変えたい値はここに集める。
enum BrowserSettings {
    /// アドレスバーにURLでない文字列が入ったときの検索先。
    static let searchEndpoint = "https://www.google.com/search"
    static let searchQueryName = "q"

    /// サイト側にSafari相当として扱ってもらうためのUser-Agent末尾。
    static let userAgentSuffix = "Version/26.0 Safari/605.1.15"

    /// 画面から外れてこれだけ経ったタブは、次に選択が変わったときに眠らせてページのプロセスを返す（秒）。
    /// 起こすと履歴ごと戻るが、ページの中の状態（書きかけの入力など）は読み込み直しで消える。
    static let tabSleepDelay: TimeInterval = 30 * 60
    /// 閲覧状態の変化を拾ってから書き出すまで待つ時間。その間の変化はまとめて一度に書く。
    /// 長いほど書く回数は減るが、アプリが落ちたときに失うタブの変化が増える（終了するときは待たずに書く）。
    static let sessionSaveDelay: Duration = .seconds(30)
    /// 閉じたタブを開き直せる数（窓ごと）。控えに戻る・進むの履歴が入るので、際限なく溜めない。
    static let closedTabLimit = 20
}
