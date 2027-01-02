cmake_minimum_required(VERSION 3.22)
project(neontagframe CXX)
set(CMAKE_CXX_STANDARD 17)

set(SHARED_DIR ${CMAKE_CURRENT_SOURCE_DIR}/../../../../cpp)
add_library(neontagframe SHARED frame_jni.cpp finder_jni.cpp resample_jni.cpp resample.cpp
            ${SHARED_DIR}/neontag_finder.cpp ${SHARED_DIR}/neontag_frame.cpp ${SHARED_DIR}/neontag_outfit.cpp)
target_include_directories(neontagframe PRIVATE ${SHARED_DIR})
# The outfit descriptions must round like JavaScript does (see neontag_frame.cpp).
target_compile_options(neontagframe PRIVATE -Wall -Wextra -ffp-contract=off)
# Runs on every camera frame, in debug builds of the app too.
set_source_files_properties(resample.cpp ${SHARED_DIR}/neontag_finder.cpp PROPERTIES COMPILE_OPTIONS "-O3")
