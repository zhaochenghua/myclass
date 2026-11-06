' MyClass headless adapter. The ExpandAnimations engine is in the adjacent
' LGPL-3.0-or-later module. Do not execute document macros or update links.
Sub Convert
    On Error GoTo Failed
    Dim doc As Object
    Dim props(3) As New com.sun.star.beans.PropertyValue
    props(0).Name = "Hidden"
    props(0).Value = True
    props(1).Name = "ReadOnly"
    props(1).Value = False ' The input is already a private per-job copy.
    props(2).Name = "MacroExecutionMode"
    props(2).Value = 0 ' com.sun.star.document.MacroExecMode.NEVER_EXECUTE
    props(3).Name = "UpdateDocMode"
    props(3).Value = 0 ' com.sun.star.document.UpdateDocMode.NO_UPDATE
    doc = StarDesktop.loadComponentFromURL(ConvertToURL(Environ("MYCLASS_ANIMATION_INPUT")), "_blank", 0, props())
    If IsNull(doc) Or IsEmpty(doc) Then Error 1001
    If Not doc.supportsService("com.sun.star.presentation.PresentationDocument") Then Error 1002
    ' Disable automatic Asian/Latin spacing and conservatively compact CJK
    ' punctuation bearings. Never enable global punctuation compression.
    NormalizePages doc.getMasterPages()
    NormalizePages doc.getDrawPages()

    If Environ("MYCLASS_PRESENTATION_STATIC") = "1" Then
        ExpandAnimations.exportToPDF(doc, ConvertToURL(Environ("MYCLASS_ANIMATION_OUTPUT")))
        WriteReport "STATIC"
        GoTo Finished
    End If

    ExpandAnimations.initializeAnimationTypes()
    slideCount = doc.getDrawPages().getCount()
    stateCount = 0
    unsupported = 0
    statePages = ""
    For i = 0 To slideCount - 1
        slide = doc.getDrawPages().getByIndex(i)
        If slide.Visible Then
            count = 1
            If ExpandAnimations.hasAnimation(slide) Then
                If Not ExpandAnimations.hasNoSupportedAnimationTargets(slide) Then
                    count = ExpandAnimations.countAnimationSteps(slide)
                End If
                If ExpandAnimations.hasUnsupportedAnimation(slide) Then unsupported = unsupported + 1
            End If
            stateCount = stateCount + count
            For stateIndex = 1 To count
                If Len(statePages) > 0 Then statePages = statePages & ","
                statePages = statePages & CStr(i + 1)
            Next stateIndex
        End If
    Next i
    If stateCount < 1 Then Error 1003
    If stateCount > CLng(Environ("MYCLASS_ANIMATION_MAX_STATES")) Then
        WriteReport "ERROR" & Chr(10) & "Too many animation states; limit=" & Environ("MYCLASS_ANIMATION_MAX_STATES")
        GoTo Finished
    End If

    ' Convert to real ODP before expanding; never rename PPT/PPTX bytes to .odp.
    doc.storeAsURL(ConvertToURL(Environ("MYCLASS_ANIMATION_ODP")), Array(ExpandAnimations.makePropertyValue("FilterName", "impress8"), ExpandAnimations.makePropertyValue("Overwrite", True)))
    ExpandAnimations.expandDocument(doc)
    stateCount = doc.getDrawPages().getCount()
    ExpandAnimations.exportToPDF(doc, ConvertToURL(Environ("MYCLASS_ANIMATION_OUTPUT")))
    WriteReport "OK" & Chr(10) & CStr(slideCount) & Chr(10) & CStr(stateCount) & Chr(10) & CStr(unsupported) & Chr(10) & statePages
    GoTo Finished
Failed:
    errorMessage = "Basic error " & CStr(Err) & ": " & Error$
    On Error Resume Next
    WriteReport "ERROR" & Chr(10) & errorMessage
Finished:
    On Error Resume Next
    doc.close(True)
    StarDesktop.terminate()
End Sub

Sub NormalizePages(pages As Object)
    For pageIndex = 0 To pages.getCount() - 1
        page = pages.getByIndex(pageIndex)
        For shapeIndex = 0 To page.getCount() - 1
            NormalizeShape page.getByIndex(shapeIndex)
        Next shapeIndex
    Next pageIndex
End Sub

Sub NormalizeShape(shape As Object)
    If shape.supportsService("com.sun.star.drawing.GroupShape") Then
        For childIndex = 0 To shape.getCount() - 1
            NormalizeShape shape.getByIndex(childIndex)
        Next childIndex
    ElseIf shape.supportsService("com.sun.star.drawing.TableShape") Then
        table = shape.Model
        For rowIndex = 0 To table.getRows().getCount() - 1
            For columnIndex = 0 To table.getColumns().getCount() - 1
                NormalizeText table.getCellByPosition(columnIndex, rowIndex)
            Next columnIndex
        Next rowIndex
    ElseIf HasUnoInterfaces(shape, "com.sun.star.text.XText") Then
        NormalizeText shape
        ' Text-path and vertical layout need different advance directions.
        If shape.getPropertySetInfo().hasPropertyByName("WritingMode") Then
            If shape.WritingMode = 0 Then CompactPunctuation shape
        End If
    End If
End Sub

Sub NormalizeText(text As Object)
    cursor = text.createTextCursor()
    cursor.gotoStart(False)
    cursor.gotoEnd(True)
    If cursor.getPropertySetInfo().hasPropertyByName("ParaIsCharacterDistance") Then
        cursor.setPropertyValue("ParaIsCharacterDistance", False)
    End If
End Sub

Sub CompactPunctuation(text As Object)
    Dim paragraphs As Object, paragraph As Object, portions As Object, portion As Object, pair As Object
    Dim value As String, leftChar As String, rightChar As String, safe As Boolean, position As Long, compactPair As Boolean
    Dim tracking As Variant, height As Variant
    paragraphs = text.createEnumeration()
    Do While paragraphs.hasMoreElements()
        paragraph = paragraphs.nextElement()
        value = paragraph.getString()
        ' Do not disturb whitespace-positioned answers, fields or explicit
        ' tracking. Work on paragraph ranges, never offsets across paragraphs.
        safe = Len(value) > 1 And Len(value) < 4096
        If InStr(value, Chr(9)) > 0 Or InStr(value, "   ") > 0 Or InStr(value, Chr(12288)) > 0 Then safe = False
        If InStr(value, Chr(10)) > 0 Or InStr(value, Chr(13)) > 0 Then safe = False
        If paragraph.ParaAdjust = 2 Or paragraph.ParaAdjust = 4 Then safe = False
        portions = paragraph.createEnumeration()
        Do While portions.hasMoreElements()
            portion = portions.nextElement()
            If portion.getPropertySetInfo().hasPropertyByName("TextField") Then
                If Not IsNull(portion.getPropertyValue("TextField")) And Not IsEmpty(portion.getPropertyValue("TextField")) Then safe = False
            End If
        Loop
        If safe Then
            For position = 1 To Len(value) - 1
                leftChar = Mid(value, position, 1)
                rightChar = Mid(value, position + 1, 1)
                ' Side bearings: opening punctuation has space on the left;
                ' closing punctuation has space on the right. Exclude ASCII,
                ' quotes (font-dependent width), ellipses and dashes.
                compactPair = IsClosingPunctuation(leftChar) Or IsOpeningPunctuation(rightChar)
                ' A shared two-character tracking range must not tighten the
                ' inside of an empty bracket pair, such as repeated （）（）.
                If IsOpeningPunctuation(rightChar) And position + 1 < Len(value) Then
                    If IsClosingPunctuation(Mid(value, position + 2, 1)) Then compactPair = False
                End If
                If compactPair Then
                    If (Asc(leftChar) < 0 Or Asc(leftChar) >= 32) And (Asc(rightChar) < 0 Or Asc(rightChar) >= 32) Then
                        pair = text.createTextCursorByRange(paragraph.getStart())
                        pair.goRight(position - 1, False)
                        pair.goRight(2, True)
                        tracking = pair.CharKerning
                        height = pair.CharHeightAsian
                        If Not IsNull(tracking) And Not IsEmpty(tracking) And Not IsNull(height) And Not IsEmpty(height) Then
                            If tracking = 0 And height > 0 And height <= 200 Then
                                ' Small advance correction only; glyph scale,
                                ' font size, line spacing and auto-fit untouched.
                                ' Impress needs a two-character range for the
                                ' inter-character adjustment to take effect.
                                pair.CharKerning = -CInt(height * 35.2778 * 0.1)
                            End If
                        End If
                    End If
                End If
            Next position
        End If
    Loop
End Sub

Function IsOpeningPunctuation(value As String) As Boolean
    IsOpeningPunctuation = InStr("（［｛〈《「『【〔", value) > 0
End Function

Function IsClosingPunctuation(value As String) As Boolean
    IsClosingPunctuation = InStr("）］｝〉》」』】〕，。、；：！？", value) > 0
End Function

Sub WriteReport(message As String)
    channel = FreeFile
    Open Environ("MYCLASS_ANIMATION_RESULT") For Output As #channel
    Print #channel, message
    Close #channel
End Sub
